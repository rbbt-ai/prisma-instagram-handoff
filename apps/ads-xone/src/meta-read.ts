import {
  ACCOUNT_ID,
  NUMERIC_ACCOUNT_ID,
  API_VERSION,
  AppError,
  object,
  date,
  safeAfter,
  encodeCursor,
  decodeCursor,
  validateInvocation,
  type Invocation,
  type Json,
} from "./contract.ts";
export type Transport = (url: URL, options: RequestInit) => Promise<Response>;
const ACCOUNT_FIELDS = "id,account_id,name,account_status,currency,timezone_name";
const FIELDS = {
  campaigns: "id,account_id,name,status,effective_status,objective",
  adsets: "id,account_id,campaign_id,name,status,effective_status,optimization_goal,billing_event,start_time,end_time",
  ads: "id,account_id,campaign_id,adset_id,name,status,effective_status",
};
const METRICS = ["spend", "impressions", "reach", "clicks", "cpc", "cpm", "ctr", "frequency"];
const IDS = ["account_id", "campaign_id", "adset_id", "ad_id"];
const NAMES = ["account_name", "campaign_name", "adset_name", "ad_name"];
const id = (v: unknown): string => {
  if (typeof v !== "string" || !/^\d{1,30}$/.test(v)) throw new AppError("PROVIDER_RESPONSE_INVALID");
  return v;
};
const decimal = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || !/^\d{1,30}(\.\d{1,15})?$/.test(v)) throw new AppError("PROVIDER_RESPONSE_INVALID");
  return v;
};
const str = (v: unknown): string | null => {
  if (v === undefined || v === null) return null;
  if (typeof v !== "string" || v.length > 2000 || /[\u0000-\u0008\u000b\u000c\u000e-\u001f]/.test(v))
    throw new AppError("PROVIDER_RESPONSE_INVALID");
  return v;
};
const owned = (v: Json) => {
  if (v.account_id !== NUMERIC_ACCOUNT_ID) throw new AppError("ACCOUNT_MISMATCH");
};
function actions(v: unknown): Json[] | null {
  if (v === undefined || v === null) return null;
  if (!Array.isArray(v) || v.length > 200) throw new AppError("PROVIDER_RESPONSE_INVALID");
  const seen = new Set<string>();
  return v.map((x) => {
    if (
      !object(x) ||
      typeof x.action_type !== "string" ||
      !/^[a-zA-Z0-9_.:]{1,160}$/.test(x.action_type) ||
      seen.has(x.action_type)
    )
      throw new AppError("PROVIDER_RESPONSE_INVALID");
    seen.add(x.action_type);
    return { action_type: x.action_type, value: decimal(x.value) };
  });
}

/** Called only inside a credential-broker operation. Never shipped as an app transport. */
export async function readAds(input: Invocation, secret: string, http: Transport): Promise<Json> {
  validateInvocation(input);
  if (!/^[A-Za-z0-9_|.-]{20,8192}$/.test(secret)) throw new AppError("AUTH_INVALID");
  const started = Date.now();
  let requests = 0;
  const versions = new Set<string>();
  async function get(edge: string, params: Record<string, string>): Promise<Json> {
    const remaining = 28000 - (Date.now() - started);
    if (++requests > 2 || remaining <= 0) throw new AppError("TIMEOUT");
    const url = new URL(`https://graph.facebook.com/${API_VERSION}/${ACCOUNT_ID}${edge ? "/" + edge : ""}`);
    for (const [k, v] of Object.entries(params)) url.searchParams.set(k, v);
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), Math.min(12000, remaining));
    try {
      const response = await http(url, {
        method: "GET",
        headers: { Authorization: `Bearer ${secret}`, Accept: "application/json" },
        redirect: "error",
        signal: controller.signal,
      });
      const reader = response.body?.getReader();
      if (!reader) throw new AppError("PROVIDER_RESPONSE_INVALID");
      const chunks: Uint8Array[] = [];
      let size = 0;
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) break;
          size += value.byteLength;
          if (size > 2000000) {
            await reader.cancel();
            throw new AppError("PROVIDER_RESPONSE_INVALID");
          }
          chunks.push(value);
        }
      } finally {
        reader.releaseLock();
      }
      let body: Json;
      try {
        body = JSON.parse(Buffer.concat(chunks).toString("utf8"));
      } catch {
        throw new AppError("PROVIDER_RESPONSE_INVALID");
      }
      if (!object(body)) throw new AppError("PROVIDER_RESPONSE_INVALID");
      if (!response.ok || body.error) {
        const code = object(body.error) ? body.error.code : null;
        if (code === 190 || response.status === 401) throw new AppError("AUTH_EXPIRED");
        if (code === 10 || code === 200 || response.status === 403) throw new AppError("PROVIDER_PERMISSION_DENIED");
        if ([4, 17, 32, 613].includes(code) || response.status === 429 || response.status >= 500)
          throw new AppError("RATE_OR_SERVICE_LIMIT");
        throw new AppError("PROVIDER_REQUEST_FAILED");
      }
      const version = response.headers.get("facebook-api-version");
      if (version && !/^v\d+\.\d+$/.test(version)) throw new AppError("PROVIDER_RESPONSE_INVALID");
      if (version) versions.add(version);
      return body;
    } catch (error) {
      if (controller.signal.aborted) throw new AppError("TIMEOUT");
      if (error instanceof AppError) throw error;
      throw new AppError("NETWORK_ERROR");
    } finally {
      clearTimeout(timer);
    }
  }
  try {
    const raw = await get("", { fields: ACCOUNT_FIELDS });
    owned(raw);
    if (
      raw.id !== ACCOUNT_ID ||
      typeof raw.currency !== "string" ||
      !/^[A-Z]{3}$/.test(raw.currency) ||
      typeof raw.timezone_name !== "string" ||
      !raw.timezone_name
    )
      throw new AppError("ACCOUNT_MISMATCH");
    try {
      new Intl.DateTimeFormat("en", { timeZone: raw.timezone_name });
    } catch {
      throw new AppError("PROVIDER_RESPONSE_INVALID");
    }
    if (!Number.isInteger(raw.account_status)) throw new AppError("PROVIDER_RESPONSE_INVALID");
    const account = {
      id: ACCOUNT_ID,
      account_id: NUMERIC_ACCOUNT_ID,
      name: str(raw.name),
      status: raw.account_status,
      currency: raw.currency,
      timezone: raw.timezone_name,
    };
    let data: Json = { account };
    if (!["health", "account"].includes(input.operation)) {
      const limit = input.limit ?? 25;
      const params: Record<string, string> = { limit: String(limit) };
      if (input.after) params.after = decodeCursor(input.after, input);
      if (input.operation === "insights") {
        params.level = input.level ?? "account";
        params.time_range = JSON.stringify({ since: input.since, until: input.until });
        params.time_increment = "all_days";
        const levelIndex = ["account", "campaign", "adset", "ad"].indexOf(params.level);
        params.fields = [
          ...IDS.slice(0, levelIndex + 1),
          ...NAMES.slice(0, levelIndex + 1),
          "account_currency",
          "date_start",
          "date_stop",
          ...METRICS,
          "actions",
          "action_values",
        ].join(",");
      } else params.fields = FIELDS[input.operation as keyof typeof FIELDS];
      const page = await get(input.operation, params);
      if (!Array.isArray(page.data) || page.data.length > limit) throw new AppError("PROVIDER_RESPONSE_INVALID");
      const seen = new Set<string>();
      const items = page.data.map((row: unknown) => {
        if (!object(row)) throw new AppError("PROVIDER_RESPONSE_INVALID");
        owned(row);
        const out: Json = {};
        if (input.operation === "insights") {
          if (
            row.account_currency !== account.currency ||
            !date(row.date_start) ||
            !date(row.date_stop) ||
            row.date_start < input.since! ||
            row.date_stop > input.until! ||
            row.date_start > row.date_stop
          )
            throw new AppError("PROVIDER_RESPONSE_INVALID");
          const levelIndex = ["account", "campaign", "adset", "ad"].indexOf(input.level ?? "account");
          for (let n = 0; n <= levelIndex; n++) {
            out[IDS[n]!] = id(row[IDS[n]!]);
            out[NAMES[n]!] = str(row[NAMES[n]!]);
          }
          out.account_currency = row.account_currency;
          out.date_start = row.date_start;
          out.date_stop = row.date_stop;
          for (const key of METRICS) out[key] = decimal(row[key]);
          out.actions = actions(row.actions);
          out.action_values = actions(row.action_values);
          const key = IDS.slice(0, levelIndex + 1)
            .map((k) => out[k])
            .join(":");
          if (seen.has(key)) throw new AppError("PROVIDER_RESPONSE_INVALID");
          seen.add(key);
        } else {
          for (const key of FIELDS[input.operation as keyof typeof FIELDS].split(","))
            out[key] = key === "id" || key.endsWith("_id") ? id(row[key]) : str(row[key]);
          if (seen.has(out.id)) throw new AppError("PROVIDER_RESPONSE_INVALID");
          seen.add(out.id);
        }
        return out;
      });
      const paging = page.paging;
      if (paging !== undefined && !object(paging)) throw new AppError("PROVIDER_CURSOR_INVALID");
      const hasMore = paging?.next !== undefined && paging?.next !== null;
      let cursor: string | null = null;
      if (hasMore) {
        const after = paging?.cursors?.after;
        if (
          typeof paging.next !== "string" ||
          !paging.next ||
          !safeAfter(after) ||
          after === params.after ||
          after.includes(secret)
        )
          throw new AppError("PROVIDER_CURSOR_INVALID");
        cursor = encodeCursor(after, input);
      }
      const args = [
        input.operation,
        "--limit",
        String(limit),
        ...(input.operation === "insights"
          ? ["--since", input.since!, "--until", input.until!, "--level", input.level ?? "account"]
          : []),
        ...(cursor ? ["--after", cursor] : []),
        "--json",
      ];
      data = {
        account,
        items,
        pagination: {
          limit,
          returned: items.length,
          hasMore,
          nextCursor: cursor,
          nextCommand: cursor ? `ravi ads-xone ${args.join(" ")}` : null,
        },
      };
      if (input.operation === "insights")
        Object.assign(data, {
          level: input.level ?? "account",
          range: { since: input.since, until: input.until, inclusive: true, timezone: account.timezone },
          attribution: "provider_default_not_verified",
          aggregation: "one_page_not_account_total",
          missingMetrics: "null_not_zero",
        });
    }
    const result = {
      data,
      provenance: {
        provider: "meta",
        apiVersion: API_VERSION,
        effectiveApiVersions: [...versions],
        accountId: ACCOUNT_ID,
        collectionStartedAt: new Date(started).toISOString(),
        collectedAt: new Date().toISOString(),
        requests,
        period: input.operation === "insights" ? "requested_range" : "current_at_collection",
      },
    };
    if (JSON.stringify(result).includes(secret)) throw new AppError("PROVIDER_RESPONSE_INVALID");
    return result;
  } finally {
    secret = "";
  }
}
