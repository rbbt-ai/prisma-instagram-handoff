import { sleep } from "bun";
import {
  ACCOUNT_ID,
  PAGE_ID,
  API_VERSION,
  USERNAME,
  AppError,
  numeric,
  validateInvocation,
  type Invocation,
  type Json,
} from "./contract.js";

const METRICS = ["views", "reach", "likes", "comments", "saved", "shares", "total_interactions"] as const;
export type Transport = (url: URL, init: RequestInit) => Promise<Response>;
export type Credential = { accessToken: string; accountId: string; pageId: string; username: string };

async function boundedJson(response: Response): Promise<Json> {
  const max = 2_000_000;
  if (Number(response.headers.get("content-length")) > max || !response.body) throw new Error("Invalid body");
  const reader = response.body.getReader();
  let size = 0;
  const chunks: Uint8Array[] = [];
  try {
    for (;;) {
      const row = await reader.read();
      if (row.done) break;
      size += row.value.byteLength;
      if (size > max) {
        await reader.cancel();
        throw new Error("Body too large");
      }
      chunks.push(row.value);
    }
    return JSON.parse(Buffer.concat(chunks).toString("utf8"));
  } finally {
    reader.releaseLock();
  }
}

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
    if (!/^\d{8,30}(?:\/(media|comments|insights))?$/.test(path))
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
        body = await boundedJson(response);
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
      if (response.status === 401 || code === 190)
        throw new AppError("AUTH_EXPIRED", "Renove a conexão gerenciada.", false, 1, code);
      const retryable = response.status === 429 || response.status >= 500 || [4, 17, 32, 613].includes(code ?? -1);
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
    return { items, pagination: this.#page(row, limit, items.length, "ravi instagram-rbbt feed") };
  }
  async #owned(postId: string): Promise<Json> {
    await this.profile();
    const post = await this.#get(postId, { fields: "id,username,media_type,media_product_type,permalink" });
    if (post.id !== postId || post.username !== USERNAME)
      throw new AppError("MEDIA_NOT_OWNED", "Publicação fora da conta autorizada.");
    return post;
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
      pagination: this.#page(row, limit, items.length, `ravi instagram-rbbt post comments ${postId}`),
      repliesIncluded: false,
    };
  }
  async insights(postId: string): Promise<Json> {
    const post = await this.#owned(postId);
    if (!["IMAGE", "CAROUSEL_ALBUM", "VIDEO"].includes(post.media_type) || post.media_product_type === "STORY")
      throw new AppError("UNSUPPORTED_MEDIA_TYPE", "Formato ainda não validado nesta versão.");
    const metrics: Json[] = [];
    for (const name of METRICS) {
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
      validateInvocation(input);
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
          period: input.operation === "post.insights" ? "provider_media_lifetime" : "current_at_collection",
          requests: this.#calls,
        },
      };
    } finally {
      this.#token = "";
      this.#profile = undefined;
    }
  }
}
