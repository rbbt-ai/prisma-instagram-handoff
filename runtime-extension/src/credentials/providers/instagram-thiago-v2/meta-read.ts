import { sleep } from "bun";
import { createHash } from "node:crypto";
import {
  ACCOUNT_ID,
  PAGE_ID,
  API_VERSION,
  USERNAME,
  AppError,
  numeric,
  validateInvocation,
  insightRange,
  parseChildrenCursor,
  type Invocation,
  type Json,
} from "./contract.js";

const METRICS = ["views", "reach", "likes", "comments", "saved", "shares", "total_interactions"] as const;
export const STORY_METRICS = [
  "views",
  "reach",
  "replies",
  "shares",
  "total_interactions",
  "follows",
  "profile_visits",
  "navigation",
] as const;
export const ACCOUNT_METRICS = [
  "views",
  "reach",
  "accounts_engaged",
  "total_interactions",
  "likes",
  "comments",
  "shares",
  "saves",
  "replies",
] as const;
export const RECENT_METRICS = ["views", "reach", "total_interactions"] as const;
export type Transport = (url: URL, init: RequestInit) => Promise<Response>;
export type Credential = { accessToken: string; accountId: string; pageId: string; username: string };

// Provider adapter: this module runs INSIDE the credential broker action boundary.
// The application CLI never imports this module or receives a provider secret.
export class MetaReadAdapter {
  #token: string;
  #profile: Json | undefined;
  #deadline: number;
  #calls = 0;
  #startedAt: string;
  #executed = false;
  constructor(
    secret: string,
    private http: Transport = fetch,
    private pause = sleep,
    private now = Date.now,
  ) {
    let credential: Credential;
    try {
      credential = JSON.parse(secret);
    } catch {
      throw new AppError("AUTH_INVALID", "A conexão gerenciada tem formato inválido.");
    }
    if (!credential || typeof credential.accessToken !== "string" || !credential.accessToken.trim())
      throw new AppError("AUTH_MISSING", "Credencial gerenciada ausente.");
    if (credential.accountId !== ACCOUNT_ID || credential.pageId !== PAGE_ID || credential.username !== USERNAME)
      throw new AppError("ACCOUNT_MISMATCH", "A conexão não corresponde à conta autorizada.");
    this.#token = credential.accessToken;
    this.#deadline = this.now() + 40_000;
    this.#startedAt = new Date(this.now()).toISOString();
  }
  #safe(value: unknown): string {
    return (typeof value === "string" ? value : "")
      .replaceAll(this.#token, "[redacted]")
      .replace(/(?:EAA|IGAA)[A-Za-z0-9_-]{30,}/g, "[redacted]")
      .replace(/(access_token=)[^&\s]+/gi, "$1[redacted]");
  }
  #url(value: unknown): string | null {
    if (typeof value !== "string" || value.includes(this.#token)) return null;
    try {
      const u = new URL(value);
      return u.protocol === "https:" &&
        !u.username &&
        !u.password &&
        ![...u.searchParams.keys()].some((k) => /token|secret/i.test(k))
        ? u.href
        : null;
    } catch {
      return null;
    }
  }
  async #get(path: string, params: Record<string, string | number> = {}): Promise<Json> {
    if (!this.#token) throw new AppError("ADAPTER_CONSUMED", "Crie uma nova consulta pelo broker.");
    if (!/^\d{8,30}(?:\/(media|stories|comments|insights|children))?$/.test(path))
      throw new AppError("INVALID_RESOURCE", "Recurso fora da allowlist.");
    const url = new URL(`https://graph.facebook.com/${API_VERSION}/${path}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, String(v));
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = this.#deadline - this.now();
      if (remaining <= 0 || this.#calls >= 20)
        throw new AppError("BUDGET_EXCEEDED", "A consulta atingiu seu limite de tempo ou chamadas.", true);
      this.#calls++;
      let response: Response;
      try {
        response = await this.http(url, {
          method: "GET",
          headers: { Authorization: `Bearer ${this.#token}` },
          redirect: "error",
          signal: AbortSignal.timeout(Math.min(12_000, remaining)),
        });
      } catch (e) {
        throw new AppError(
          e instanceof Error && /timeout|abort/i.test(e.name) ? "TIMEOUT" : "NETWORK_ERROR",
          "A Meta não respondeu à consulta.",
          true,
        );
      }
      let body: Json;
      try {
        body = (await response.json()) as Json;
        if (!body || typeof body !== "object" || Array.isArray(body)) throw new Error();
      } catch {
        // Gateways may return HTML on rate limits/outages. HTTP status still
        // controls bounded retries; provider content is never copied to errors.
        if (response.status === 401) throw new AppError("AUTH_EXPIRED", "Renove a conexão gerenciada.");
        if (response.status === 403)
          throw new AppError("PROVIDER_PERMISSION_DENIED", "A conexão não permite essa leitura na Meta.");
        if (response.status === 429 || response.status >= 500) {
          if (attempt === 0) {
            await this.pause(250);
            continue;
          }
          throw new AppError("RATE_OR_SERVICE_LIMIT", "A Meta limitou a consulta ou está indisponível.", true);
        }
        throw new AppError("PROVIDER_RESPONSE_INVALID", "Resposta da Meta fora do formato esperado.");
      }
      if (response.ok && !body.error) return body;
      const code = numeric(body.error?.code) ?? undefined;
      if (response.status === 401 || code === 190 || code === 102)
        throw new AppError("AUTH_EXPIRED", "Renove a conexão gerenciada.", false, 1, code);
      const retryable =
        response.status === 429 || response.status >= 500 || [4, 17, 32, 613, 80002].includes(code ?? -1);
      if (retryable && attempt === 0) {
        await this.pause(250);
        continue;
      }
      if (retryable)
        throw new AppError("RATE_OR_SERVICE_LIMIT", "A Meta limitou a consulta ou está indisponível.", true, 1, code);
      if (response.status === 403 || [10, 200].includes(code ?? -1))
        throw new AppError("PROVIDER_PERMISSION_DENIED", "A conexão não permite essa leitura na Meta.", false, 1, code);
      throw new AppError(
        "PROVIDER_REQUEST_FAILED",
        "A Meta recusou o recurso ou a métrica solicitada.",
        false,
        1,
        code,
      );
    }
    throw new AppError("PROVIDER_REQUEST_FAILED", "Consulta não concluída.");
  }
  async profile(): Promise<Json> {
    if (this.#profile) return this.#profile;
    const p = await this.#get(ACCOUNT_ID, { fields: "id,username,name,followers_count,follows_count,media_count" });
    if (p.id !== ACCOUNT_ID || p.username !== USERNAME)
      throw new AppError("ACCOUNT_MISMATCH", "A Meta respondeu com outra conta.");
    return (this.#profile = {
      id: ACCOUNT_ID,
      username: USERNAME,
      name: this.#safe(p.name),
      followers: numeric(p.followers_count),
      following: numeric(p.follows_count),
      posts: numeric(p.media_count),
      url: `https://www.instagram.com/${USERNAME}/`,
    });
  }
  #rows(row: Json, limit: number): Json[] {
    if (
      !Array.isArray(row.data) ||
      row.data.length > limit ||
      row.data.some((r: unknown) => !r || typeof r !== "object" || Array.isArray(r))
    )
      throw new AppError("PROVIDER_RESPONSE_INVALID", "Coleção da Meta inválida ou acima do limite.");
    return row.data;
  }
  #page(row: Json, limit: number, returned: number, base: string): Json {
    const hasMore = typeof row.paging?.next === "string" && row.paging.next.length > 0;
    const cursor = hasMore ? row.paging?.cursors?.after : null;
    if (
      hasMore &&
      (typeof cursor !== "string" || !/^[A-Za-z0-9_=+/-]{1,2048}$/.test(cursor) || cursor.includes(this.#token))
    )
      throw new AppError("PROVIDER_CURSOR_INVALID", "A Meta indicou outra página sem um cursor seguro.");
    return {
      limit,
      returned,
      hasMore,
      nextCursor: cursor,
      nextCommand: hasMore ? `${base} --limit ${limit} --after '${cursor}' --json` : null,
      coverage: "single_page",
    };
  }
  #post(p: Json): Json {
    if (typeof p.id !== "string" || !/^\d{8,30}$/.test(p.id))
      throw new AppError("PROVIDER_RESPONSE_INVALID", "Publicação sem ID válido.");
    return {
      id: p.id,
      caption: this.#safe(p.caption),
      type: this.#safe(p.media_type),
      productType: this.#safe(p.media_product_type),
      publishedAt: this.#safe(p.timestamp),
      url: this.#url(p.permalink),
      likes: numeric(p.like_count),
      comments: numeric(p.comments_count),
    };
  }
  async feed(limit = 12, after?: string): Promise<Json> {
    await this.profile();
    const row = await this.#get(`${ACCOUNT_ID}/media`, {
      fields: "id,caption,media_type,media_product_type,timestamp,permalink,like_count,comments_count",
      limit,
      ...(after ? { after } : {}),
    });
    const items = this.#rows(row, limit).map((r) => this.#post(r));
    return { items, pagination: this.#page(row, limit, items.length, "ravi instagram-thiago-v2 feed") };
  }
  async #owned(postId: string, details = false): Promise<Json> {
    await this.profile();
    const post = await this.#get(postId, {
      fields:
        "id,username,media_type,media_product_type,permalink" +
        (details ? ",caption,timestamp,like_count,comments_count,media_url,thumbnail_url" : ""),
    });
    if (post.id !== postId || post.username !== USERNAME)
      throw new AppError("MEDIA_NOT_OWNED", "Publicação fora da conta autorizada.");
    return post;
  }
  async mediaDetails(postId: string): Promise<Json> {
    const p = await this.#owned(postId, true);
    if (!["IMAGE", "VIDEO", "CAROUSEL_ALBUM"].includes(p.media_type) || p.media_product_type === "STORY")
      throw new AppError("UNSUPPORTED_MEDIA_TYPE", "Use uma publicação de feed ou Reel próprio.");
    return {
      ...this.#post(p),
      mediaUrl: this.#url(p.media_url),
      thumbnailUrl: this.#url(p.thumbnail_url),
      scope: "media_object",
      childrenIncluded: false,
    };
  }
  async mediaChildren(postId: string, limit = 25, after?: string): Promise<Json> {
    const position = parseChildrenCursor(after, postId);
    const sourceLimit = position?.l ?? limit;
    const sourceAfter = position ? position.a : after;
    const offset = position?.o ?? 0;
    const parent = await this.#owned(postId);
    if (parent.media_type !== "CAROUSEL_ALBUM" || parent.media_product_type === "STORY")
      throw new AppError("UNSUPPORTED_MEDIA_TYPE", "Use o ID do álbum de carrossel próprio.");
    const row = await this.#get(`${postId}/children`, {
      fields: "id,media_type,media_url,thumbnail_url,timestamp",
      limit: sourceLimit,
      ...(sourceAfter ? { after: sourceAfter } : {}),
    });
    const seen = new Set<string>();
    const all = this.#rows(row, 50).map((p) => {
      if (
        typeof p.id !== "string" ||
        !/^\d{8,30}$/.test(p.id) ||
        p.id === postId ||
        seen.has(p.id) ||
        !["IMAGE", "VIDEO"].includes(p.media_type)
      )
        throw new AppError("PROVIDER_RESPONSE_INVALID", "Filho de carrossel inválido.");
      seen.add(p.id);
      return {
        id: p.id,
        type: p.media_type,
        publishedAt: this.#safe(p.timestamp) || null,
        mediaUrl: this.#url(p.media_url),
        thumbnailUrl: this.#url(p.thumbnail_url),
      };
    });
    const base = `ravi instagram-thiago-v2 media children ${postId}`;
    const providerPage = this.#page(row, sourceLimit, all.length, base);
    if (providerPage.hasMore && (providerPage.nextCursor === sourceAfter || /^RSC\d+_/.test(providerPage.nextCursor)))
      throw new AppError("PROVIDER_CURSOR_INVALID", "A Meta não devolveu um cursor de avanço seguro.");
    const fingerprint = createHash("sha256")
      .update(JSON.stringify([ACCOUNT_ID, API_VERSION, postId, all.map((p) => [p.id, p.type, p.publishedAt])]))
      .digest("hex");
    if (position && (position.h !== fingerprint || offset >= all.length))
      throw new AppError("CHILDREN_CURSOR_STALE", "A coleção do carrossel mudou. Reinicie media children sem --after.");
    const items = all.slice(offset, offset + limit);
    let nextCursor = providerPage.nextCursor;
    if (offset + items.length < all.length) {
      nextCursor =
        "RSC1_" +
        Buffer.from(
          JSON.stringify({
            p: postId,
            l: sourceLimit,
            a: sourceAfter ?? null,
            o: offset + items.length,
            h: fingerprint,
          }),
        ).toString("base64url");
      if (nextCursor.length > 2048 || nextCursor.includes(this.#token) || sourceAfter?.includes(this.#token))
        throw new AppError(
          "PROVIDER_CURSOR_INVALID",
          "Não foi possível produzir um cursor de carrossel limitado e seguro.",
        );
    }
    const hasMore = nextCursor !== null;
    return {
      postId,
      parentType: "CAROUSEL_ALBUM",
      items,
      pagination: {
        limit,
        returned: items.length,
        hasMore,
        nextCursor,
        nextCommand: hasMore ? `${base} --limit ${limit} --after '${nextCursor}' --json` : null,
        coverage: "single_page",
        providerReturned: all.length,
        offset,
      },
      insightsIncluded: false,
    };
  }
  async #accountMetric(name: string, range: ReturnType<typeof insightRange>, breakdown = false): Promise<Json> {
    const unavailable = (reason: string, providerCode?: number) => ({
      name,
      value: null,
      status: "unavailable",
      period: "day",
      metricType: "total_value",
      reason,
      ...(breakdown ? { breakdowns: [] } : {}),
      ...(providerCode === undefined ? {} : { providerCode }),
    });
    try {
      const row = await this.#get(`${ACCOUNT_ID}/insights`, {
        metric: name,
        period: "day",
        metric_type: "total_value",
        since: range.sinceUnix,
        until: range.untilUnix,
        ...(breakdown ? { breakdown: "follow_type" } : {}),
      });
      const rows = this.#rows(row, 1);
      if (!rows.length) return unavailable("not_returned");
      const item = rows[0]!;
      if (item.name !== name || item.period !== "day" || (item.values !== undefined && item.total_value === undefined))
        throw new AppError("PROVIDER_RESPONSE_INVALID", "Métrica, período ou agregação da conta divergente.");
      if (item.total_value != null && (typeof item.total_value !== "object" || Array.isArray(item.total_value)))
        throw new AppError("PROVIDER_RESPONSE_INVALID", "Agregação da conta inválida.");
      const total = numeric(item.total_value?.value);
      if (total !== null && total < 0) throw new AppError("PROVIDER_RESPONSE_INVALID", "Contador da conta inválido.");
      const result: Json = {
        name,
        value: total,
        status: total === null ? "unavailable" : "available",
        period: "day",
        metricType: "total_value",
        reason: total === null ? "not_returned_or_not_numeric" : null,
      };
      if (breakdown) {
        const groups = item.total_value?.breakdowns ?? [];
        if (!Array.isArray(groups) || groups.length > 1)
          throw new AppError("PROVIDER_RESPONSE_INVALID", "Decomposição de seguidores inválida.");
        result.breakdowns = groups.map((g: Json) => {
          if (
            !g ||
            !Array.isArray(g.dimension_keys) ||
            g.dimension_keys.length !== 1 ||
            g.dimension_keys[0] !== "follow_type" ||
            !Array.isArray(g.results) ||
            g.results.length > 10
          )
            throw new AppError("PROVIDER_RESPONSE_INVALID", "Dimensões de seguidores inválidas.");
          const seen = new Set<string>();
          return {
            dimensionKeys: ["follow_type"],
            results: g.results.map((r: Json) => {
              const label = r?.dimension_values?.[0];
              if (
                !Array.isArray(r?.dimension_values) ||
                r.dimension_values.length !== 1 ||
                typeof label !== "string" ||
                !/^[A-Za-z0-9_]{1,64}$/.test(label) ||
                seen.has(label)
              )
                throw new AppError("PROVIDER_RESPONSE_INVALID", "Categoria de seguidores inválida.");
              seen.add(label);
              const value = numeric(r.value);
              if (value !== null && value < 0)
                throw new AppError("PROVIDER_RESPONSE_INVALID", "Contador de seguidores inválido.");
              if (
                r.end_time != null &&
                (typeof r.end_time !== "string" ||
                  !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(r.end_time) ||
                  !Number.isFinite(Date.parse(r.end_time)))
              )
                throw new AppError("PROVIDER_RESPONSE_INVALID", "Data da métrica de seguidores inválida.");
              return {
                dimensionValues: [this.#safe(label)],
                value,
                endTime: r.end_time == null ? null : this.#safe(r.end_time),
                status: value === null ? "unavailable" : "available",
                reason: value === null ? "not_returned_or_not_numeric" : null,
              };
            }),
          };
        });
        const entries = result.breakdowns.flatMap((g: Json) => g.results);
        const hasValue = entries.some((r: Json) => r.status === "available");
        result.status = hasValue ? "available" : "unavailable";
        result.reason = hasValue ? null : "breakdown_not_available";
        result.partial = !entries.length || entries.some((r: Json) => r.status !== "available");
      }
      return result;
    } catch (error) {
      if (
        !(error instanceof AppError) ||
        error.code !== "PROVIDER_REQUEST_FAILED" ||
        ![100, 3006].includes(error.providerCode ?? -1)
      )
        throw error;
      return unavailable(
        error.providerCode === 3006 ? "insufficient_audience" : "provider_rejected_or_unavailable",
        error.providerCode,
      );
    }
  }
  async accountInsights(since: string, until: string): Promise<Json> {
    const range = insightRange(since, until, this.now());
    await this.profile();
    const metrics: Json[] = [];
    for (const name of ACCOUNT_METRICS) metrics.push(await this.#accountMetric(name, range));
    return {
      range,
      aggregation: "account_total_value",
      scope: "provider_account_including_paid_where_applicable",
      metrics,
      partial: metrics.some((m) => m.status !== "available"),
    };
  }
  async audienceFollowers(since: string, until: string): Promise<Json> {
    const range = insightRange(since, until, this.now());
    const p = await this.profile();
    const currentCollectedAt = new Date(this.now()).toISOString();
    const flows = await this.#accountMetric("follows_and_unfollows", range, true);
    return {
      range,
      current: {
        value: p.followers,
        status: p.followers === null ? "unavailable" : "available",
        source: "profile.followers_count",
        collectedAt: currentCollectedAt,
      },
      flows,
      netChange: null,
      netChangeReason: "not_derived_from_provider_categories",
      dailySeriesIncluded: false,
      partial: p.followers === null || flows.status !== "available" || flows.partial === true,
    };
  }
  async audienceInsights(audience = "followers", breakdown = "country", timeframe = "this_month"): Promise<Json> {
    await this.profile();
    const metric = audience === "followers" ? "follower_demographics" : "engaged_audience_demographics";
    const base = {
      audience,
      metric,
      breakdown,
      timeframe,
      period: "lifetime",
      metricType: "total_value",
      coverage: {
        maxCategories: 45,
        demographicSubsetOnly: true,
        representsWholeAudience: false,
        percentagesComputed: false,
      },
    };
    const unavailable = (reason: string, providerCode?: number) => ({
      ...base,
      items: [],
      status: "unavailable",
      reason,
      partial: true,
      ...(providerCode === undefined ? {} : { providerCode }),
    });
    try {
      const row = await this.#get(`${ACCOUNT_ID}/insights`, {
        metric,
        period: "lifetime",
        metric_type: "total_value",
        breakdown,
        timeframe,
      });
      const rows = this.#rows(row, 1);
      if (!rows.length) return unavailable("not_returned_or_suppressed");
      const m = rows[0]!;
      if (
        m.name !== metric ||
        m.period !== "lifetime" ||
        !m.total_value ||
        typeof m.total_value !== "object" ||
        Array.isArray(m.total_value)
      )
        throw new AppError("PROVIDER_RESPONSE_INVALID", "Resposta demográfica divergente.");
      const groups = m.total_value.breakdowns;
      if (groups === undefined) return unavailable("breakdown_not_available");
      if (!Array.isArray(groups) || groups.length > 1)
        throw new AppError("PROVIDER_RESPONSE_INVALID", "Decomposição demográfica inválida.");
      if (!groups.length) return unavailable("not_returned_or_suppressed");
      const g = groups[0];
      if (
        !g ||
        !Array.isArray(g.dimension_keys) ||
        ![1, 2].includes(g.dimension_keys.length) ||
        new Set(g.dimension_keys).size !== g.dimension_keys.length ||
        !g.dimension_keys.includes(breakdown) ||
        g.dimension_keys.some((k: unknown) => k !== breakdown && k !== "timeframe") ||
        !Array.isArray(g.results) ||
        g.results.length > 45
      )
        throw new AppError("PROVIDER_RESPONSE_INVALID", "Dimensões demográficas inválidas.");
      const keyIndex = g.dimension_keys.indexOf(breakdown),
        timeframeIndex = g.dimension_keys.indexOf("timeframe"),
        seen = new Set<string>();
      const items = g.results.map((r: Json) => {
        const values = r?.dimension_values;
        if (
          !Array.isArray(values) ||
          values.length !== g.dimension_keys.length ||
          values.some((v) => typeof v !== "string" || !v.trim() || v.length > 200 || /[\u0000-\u001f]/.test(v))
        )
          throw new AppError("PROVIDER_RESPONSE_INVALID", "Categoria demográfica inválida.");
        const key = values[keyIndex].normalize("NFKC");
        if (seen.has(key)) throw new AppError("PROVIDER_RESPONSE_INVALID", "Categoria demográfica duplicada.");
        seen.add(key);
        const returnedTimeframe = timeframeIndex < 0 ? null : values[timeframeIndex];
        const allowedTimeframes =
          timeframe === "this_month" ? ["THIS_MONTH", "LAST_30_DAYS"] : ["THIS_WEEK", "LAST_7_DAYS"];
        if (returnedTimeframe !== null && !allowedTimeframes.includes(returnedTimeframe.toUpperCase()))
          throw new AppError("PROVIDER_RESPONSE_INVALID", "Janela demográfica divergente.");
        const value = numeric(r.value);
        if (value !== null && (!Number.isInteger(value) || value < 0))
          throw new AppError("PROVIDER_RESPONSE_INVALID", "Contagem demográfica inválida.");
        return {
          category: this.#safe(values[keyIndex]),
          providerTimeframe: returnedTimeframe === null ? null : this.#safe(returnedTimeframe),
          value,
          status: value === null ? "unavailable" : "available",
          reason: value === null ? "not_returned_or_not_numeric" : null,
        };
      });
      if (!items.length) return unavailable("not_returned_or_suppressed");
      const available = items.filter((i: Json) => i.status === "available").length;
      return {
        ...base,
        items,
        status: available ? "available" : "unavailable",
        reason: available ? null : "no_numeric_categories",
        partial: available < items.length,
      };
    } catch (error) {
      if (
        !(error instanceof AppError) ||
        error.code !== "PROVIDER_REQUEST_FAILED" ||
        ![100, 3006].includes(error.providerCode ?? -1)
      )
        throw error;
      return unavailable(
        error.providerCode === 3006 ? "insufficient_audience" : "provider_rejected_or_unavailable",
        error.providerCode,
      );
    }
  }
  async recentMedia(since: string, until: string, limit = 25, after?: string, command = "media recent"): Promise<Json> {
    const range = insightRange(since, until, this.now());
    const feed = await this.feed(limit, after);
    const seen = new Set<string>();
    let unclassified = 0,
      outsideWindow = 0;
    const items = feed.items.filter((item: Json) => {
      if (seen.has(item.id)) throw new AppError("PROVIDER_RESPONSE_INVALID", "Publicação duplicada na página.");
      seen.add(item.id);
      if (item.productType === "STORY")
        throw new AppError("PROVIDER_RESPONSE_INVALID", "Story inesperado no feed de publicações.");
      const time =
        typeof item.publishedAt === "string" && /^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:?\d{2})$/.test(item.publishedAt)
          ? Date.parse(item.publishedAt)
          : NaN;
      if (!Number.isFinite(time)) {
        unclassified++;
        return false;
      }
      if (time < range.sinceUnix * 1000 || time > range.untilUnix * 1000) {
        outsideWindow++;
        return false;
      }
      return true;
    });
    const p = feed.pagination;
    return {
      range,
      items,
      coverage: {
        scope: "returned_feed_page",
        scanned: feed.items.length,
        matched: items.length,
        unclassified,
        outsideWindow,
        hasMore: p.hasMore,
        representsWholeAccount: false,
        representsWholeWindow: false,
      },
      pagination: {
        ...p,
        returned: items.length,
        nextCommand: p.hasMore
          ? `ravi instagram-thiago-v2 ${command} --since ${since} --until ${until} --limit ${limit} --after '${p.nextCursor}' --json`
          : null,
      },
      partial: unclassified > 0,
    };
  }
  async recentInsights(since: string, until: string, limit = 3, after?: string): Promise<Json> {
    const page = await this.recentMedia(since, until, limit, after, "analytics recent");
    const items: Json[] = [];
    for (const item of page.items) {
      const insights = await this.insights(item.id, RECENT_METRICS);
      if (insights.metrics.some((m: Json) => m.status === "available" && (m.period !== "lifetime" || m.value < 0)))
        throw new AppError("PROVIDER_RESPONSE_INVALID", "Métrica de publicação fora do período ou faixa esperados.");
      items.push({ ...item, insights });
    }
    return {
      ...page,
      items,
      metricPeriod: "provider_media_lifetime",
      rangeFilters: "publication_timestamp_only",
      smallSample: items.length < 5,
      partial: page.partial || items.some((i) => i.insights.partial),
      interpretation:
        "Amostra limitada; métricas acumuladas por post na coleta, não interações ocorridas no intervalo de publicação. Idades de posts não são equivalentes.",
    };
  }
  async stories(limit = 25, after?: string): Promise<Json> {
    await this.profile();
    const row = await this.#get(`${ACCOUNT_ID}/stories`, {
      fields: "id,username,media_type,media_product_type,timestamp,permalink,media_url,thumbnail_url",
      limit,
      ...(after ? { after } : {}),
    });
    const items = this.#rows(row, limit).map((p) => {
      if (
        typeof p.id !== "string" ||
        !/^\d{8,30}$/.test(p.id) ||
        !["IMAGE", "VIDEO"].includes(p.media_type) ||
        p.media_product_type !== "STORY"
      )
        throw new AppError(
          "PROVIDER_RESPONSE_INVALID",
          "A Meta devolveu um Story sem identificação ou formato válido.",
        );
      if (p.username !== USERNAME) throw new AppError("MEDIA_NOT_OWNED", "Story fora da conta autorizada.");
      return {
        id: p.id,
        type: p.media_type,
        productType: "STORY",
        publishedAt: this.#safe(p.timestamp) || null,
        url: this.#url(p.permalink),
        mediaUrl: this.#url(p.media_url),
        thumbnailUrl: this.#url(p.thumbnail_url),
      };
    });
    return {
      items,
      pagination: this.#page(row, limit, items.length, "ravi instagram-thiago-v2 stories list"),
      availability: "active_at_collection",
      historicalArchive: false,
    };
  }
  async storyInsights(storyId: string): Promise<Json> {
    await this.profile();
    let story: Json;
    try {
      story = await this.#owned(storyId);
    } catch (error) {
      if (error instanceof AppError && error.code === "PROVIDER_REQUEST_FAILED" && error.providerCode === 100)
        throw new AppError(
          "STORY_UNAVAILABLE",
          "Story indisponível: pode ter expirado, sido removido ou estar inacessível. Consulte stories list.",
          false,
          1,
          100,
        );
      throw error;
    }
    if (story.media_product_type !== "STORY" || !["IMAGE", "VIDEO"].includes(story.media_type))
      throw new AppError(
        "UNSUPPORTED_MEDIA_TYPE",
        "Use stories insights somente para Stories próprios; para posts, use post insights.",
      );
    const metrics: Json[] = [];
    for (const name of STORY_METRICS) {
      try {
        const row = await this.#get(`${storyId}/insights`, { metric: name, period: "lifetime" });
        const item = this.#rows(row, 10).find((m) => m.name === name);
        const value = numeric(item?.total_value?.value ?? item?.values?.[0]?.value);
        metrics.push({
          name,
          value,
          status: value === null ? "unavailable" : "available",
          period: this.#safe(item?.period) || null,
          endTime: this.#safe(item?.values?.[0]?.end_time) || null,
          reason: value === null ? "not_returned_or_not_numeric" : null,
        });
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "PROVIDER_REQUEST_FAILED" || error.providerCode !== 100)
          throw error;
        metrics.push({
          name,
          value: null,
          status: "unavailable",
          period: null,
          endTime: null,
          reason: "provider_rejected_or_unavailable",
          providerCode: 100,
        });
      }
    }
    return {
      storyId,
      type: story.media_type,
      productType: "STORY",
      aggregation: "media_object",
      metrics,
      partial: metrics.some((m) => m.status !== "available"),
      historicalArchive: false,
    };
  }
  async comments(postId: string, limit = 25, after?: string): Promise<Json> {
    await this.#owned(postId);
    const row = await this.#get(`${postId}/comments`, {
      fields: "id,text,username,timestamp,like_count",
      limit,
      ...(after ? { after } : {}),
    });
    const items = this.#rows(row, limit).map((p) => ({
      id: this.#safe(p.id),
      text: this.#safe(p.text),
      username: this.#safe(p.username),
      publishedAt: this.#safe(p.timestamp),
      likes: numeric(p.like_count),
    }));
    return {
      postId,
      items,
      pagination: this.#page(row, limit, items.length, `ravi instagram-thiago-v2 post comments ${postId}`),
      repliesIncluded: false,
    };
  }
  async insights(postId: string, names: readonly string[] = METRICS): Promise<Json> {
    const post = await this.#owned(postId);
    if (!["IMAGE", "CAROUSEL_ALBUM", "VIDEO"].includes(post.media_type) || post.media_product_type === "STORY")
      throw new AppError("UNSUPPORTED_MEDIA_TYPE", "Formato ainda não validado nesta versão.");
    const metrics: Json[] = [];
    for (const name of names) {
      try {
        const row = await this.#get(`${postId}/insights`, { metric: name });
        const item = this.#rows(row, 10).find((m) => m.name === name);
        const value = numeric(item?.total_value?.value ?? item?.values?.[0]?.value);
        metrics.push({
          name,
          value,
          status: value === null ? "unavailable" : "available",
          period: this.#safe(item?.period) || null,
          endTime: this.#safe(item?.values?.[0]?.end_time) || null,
          reason: value === null ? "not_returned_or_not_numeric" : null,
        });
      } catch (error) {
        if (!(error instanceof AppError) || error.code !== "PROVIDER_REQUEST_FAILED" || error.providerCode !== 100)
          throw error;
        metrics.push({
          name,
          value: null,
          status: "unavailable",
          period: null,
          endTime: null,
          reason: "provider_rejected_metric",
          providerCode: 100,
        });
      }
    }
    return {
      postId,
      type: this.#safe(post.media_type),
      aggregation: "media_object",
      metrics,
      partial: metrics.some((m) => m.status !== "available"),
    };
  }
  async execute(input: Invocation): Promise<Json> {
    if (this.#executed) throw new AppError("ADAPTER_CONSUMED", "Crie uma nova consulta pelo broker.");
    this.#executed = true;
    try {
      validateInvocation(input, this.now());
      let data: Json;
      switch (input.operation) {
        case "health":
          data = { externalVerified: true, account: (await this.profile()).username, readOnly: true };
          break;
        case "profile":
          data = await this.profile();
          break;
        case "feed":
          data = await this.feed(input.limit, input.after);
          break;
        case "post.last": {
          const feed = await this.feed(1);
          if (!feed.items.length) throw new AppError("NO_POSTS", "Nenhuma publicação disponível nesta consulta.");
          data = feed.items[0];
          break;
        }
        case "post.comments":
          data = await this.comments(input.postId!, input.limit, input.after);
          break;
        case "post.insights":
          data = await this.insights(input.postId!);
          break;
        case "overview":
          data = { profile: await this.profile(), feed: await this.feed(6) };
          break;
        case "stories.list":
          data = await this.stories(input.limit, input.after);
          break;
        case "stories.insights":
          data = await this.storyInsights(input.storyId!);
          break;
        case "media.details":
          data = await this.mediaDetails(input.postId!);
          break;
        case "media.children":
          data = await this.mediaChildren(input.postId!, input.limit, input.after);
          break;
        case "account.insights":
          data = await this.accountInsights(input.since!, input.until!);
          break;
        case "audience.followers":
          data = await this.audienceFollowers(input.since!, input.until!);
          break;
        case "audience.insights":
          data = await this.audienceInsights(input.audience, input.breakdown, input.timeframe);
          break;
        case "media.recent":
          data = await this.recentMedia(input.since!, input.until!, input.limit, input.after);
          break;
        case "analytics.recent":
          data = await this.recentInsights(input.since!, input.until!, input.limit, input.after);
          break;
      }
      return {
        data,
        provenance: {
          provider: "meta",
          apiVersion: API_VERSION,
          account: USERNAME,
          accountId: ACCOUNT_ID,
          collectionStartedAt: this.#startedAt,
          collectedAt: new Date(this.now()).toISOString(),
          period:
            input.operation === "audience.insights"
              ? "provider_demographic_timeframe"
              : input.operation === "analytics.recent"
                ? "media_lifetime_for_publication_window"
                : ["account.insights", "audience.followers"].includes(input.operation)
                  ? "requested_range"
                  : ["post.insights", "stories.insights"].includes(input.operation)
                    ? "provider_media_lifetime"
                    : "current_at_collection",
          requests: this.#calls,
        },
      };
    } finally {
      this.#token = "";
      this.#profile = undefined;
    }
  }
}
