export const APP_ID = "instagram-thiago-v2";
export const ACCOUNT_ID = "17841400981750090";
export const PAGE_ID = "983570941504105";
export const USERNAME = "thiago_freire";
export const CONNECTION = "thiago-v2";
export const API_VERSION = "v22.0";
export const EXPANSION_OPERATIONS = [
  "account.insights",
  "audience.followers",
  "media.details",
  "media.children",
] as const;
export const ANALYSIS_OPERATIONS = ["audience.insights", "media.recent", "analytics.recent"] as const;
export const AUDIENCES = ["followers", "engaged"] as const;
export const DEMOGRAPHIC_BREAKDOWNS = ["country", "city", "age", "gender"] as const;
export const DEMOGRAPHIC_TIMEFRAMES = ["this_month", "this_week"] as const;
export const OPERATIONS = [
  "health",
  "profile",
  "feed",
  "post.last",
  "post.comments",
  "post.insights",
  "overview",
  "stories.list",
  "stories.insights",
  ...EXPANSION_OPERATIONS,
  ...ANALYSIS_OPERATIONS,
] as const;
export type Operation = (typeof OPERATIONS)[number];
export type Invocation = {
  operation: Operation;
  postId?: string;
  storyId?: string;
  limit?: number;
  after?: string;
  remote?: boolean;
  since?: string;
  until?: string;
  audience?: string;
  breakdown?: string;
  timeframe?: string;
};
export type Json = Record<string, any>;

export class AppError extends Error {
  constructor(
    public code: string,
    message: string,
    public retryable = false,
    public exitCode = 1,
    public providerCode?: number,
  ) {
    super(message);
  }
}
export const invalid = (message: string): never => {
  throw new AppError("INVALID_ARGUMENT", message, false, 2);
};
export type ChildrenCursor = { p: string; l: number; a: string | null; o: number; h: string };
// A position inside one bounded provider page, not a credential or authorization.
// Parse before the broker resolves credentials; never accept URLs or extra fields.
export function parseChildrenCursor(after: string | undefined, postId: string): ChildrenCursor | null {
  if (!after || !/^RSC\d+_/.test(after)) return null;
  const bad = () => invalid("Cursor de carrossel inválido. Reinicie media children sem --after.");
  if (!after.startsWith("RSC1_") || after.length > 2048) return bad();
  const encoded = after.slice(5);
  let value: any;
  try {
    const bytes = Buffer.from(encoded, "base64url");
    if (bytes.toString("base64url") !== encoded) return bad();
    value = JSON.parse(bytes.toString("utf8"));
  } catch {
    return bad();
  }
  if (
    !value ||
    typeof value !== "object" ||
    Array.isArray(value) ||
    Object.keys(value).sort().join(",") !== "a,h,l,o,p" ||
    value.p !== postId ||
    !Number.isInteger(value.l) ||
    value.l < 1 ||
    value.l > 50 ||
    !Number.isInteger(value.o) ||
    value.o < 1 ||
    value.o >= 50 ||
    (value.a !== null &&
      (typeof value.a !== "string" || !/^[A-Za-z0-9_=+/-]{1,2048}$/.test(value.a) || /^RSC\d+_/.test(value.a))) ||
    typeof value.h !== "string" ||
    !/^[a-f0-9]{64}$/.test(value.h)
  )
    return bad();
  return value;
}
export function insightRange(
  since?: string,
  until?: string,
  now = Date.now(),
): { since: string; until: string; sinceUnix: number; untilUnix: number; timezone: string; boundary: string } {
  const parse = (value: unknown): number => {
    if (typeof value !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(value)) return NaN;
    const ms = Date.parse(`${value}T00:00:00Z`);
    return Number.isFinite(ms) && new Date(ms).toISOString().slice(0, 10) === value ? ms : NaN;
  };
  const start = parse(since),
    end = parse(until),
    day = 86_400_000,
    today = Math.floor(now / day) * day;
  if (
    !Number.isFinite(start) ||
    !Number.isFinite(end) ||
    start >= end ||
    end - start > 30 * day ||
    start < today - 90 * day ||
    end > today
  )
    invalid(
      "Informe --since e --until como YYYY-MM-DD UTC, início anterior ao fim, janela até 30 dias, início nos últimos 90 dias e fim até hoje UTC.",
    );
  return {
    since: since!,
    until: until!,
    sinceUnix: start / 1000,
    untilUnix: end / 1000,
    timezone: "UTC",
    boundary: "provider_inclusive",
  };
}
export function validateInvocation(input: Invocation, now = Date.now()): void {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid("Informe uma invocação estruturada.");
  if (!OPERATIONS.includes(input.operation)) invalid("Operação desconhecida. Consulte o help do app.");
  if (
    Object.keys(input).some(
      (k) =>
        ![
          "operation",
          "postId",
          "storyId",
          "limit",
          "after",
          "remote",
          "since",
          "until",
          "audience",
          "breakdown",
          "timeframe",
        ].includes(k),
    )
  )
    invalid("Campo não reconhecido.");
  if (input.operation === "audience.insights") {
    if (
      !(AUDIENCES as readonly unknown[]).includes(input.audience === undefined ? "followers" : input.audience) ||
      !(DEMOGRAPHIC_BREAKDOWNS as readonly unknown[]).includes(
        input.breakdown === undefined ? "country" : input.breakdown,
      ) ||
      !(DEMOGRAPHIC_TIMEFRAMES as readonly unknown[]).includes(
        input.timeframe === undefined ? "this_month" : input.timeframe,
      )
    )
      invalid("Use audience followers|engaged, breakdown country|city|age|gender e timeframe this_month|this_week.");
  } else if (input.audience !== undefined || input.breakdown !== undefined || input.timeframe !== undefined)
    invalid("Esta operação não recebe parâmetros demográficos.");
  const ranged = ["account.insights", "audience.followers", "media.recent", "analytics.recent"].includes(
    input.operation,
  );
  if (ranged) insightRange(input.since, input.until, now);
  else if (input.since !== undefined || input.until !== undefined) invalid("Esta operação não recebe intervalo.");
  const post = ["post.comments", "post.insights", "media.details", "media.children"].includes(input.operation);
  if (post && (typeof input.postId !== "string" || !/^\d{8,30}$/.test(input.postId)))
    invalid("Informe o ID numérico de uma publicação própria.");
  if (!post && input.postId !== undefined) invalid("Esta operação não recebe publicação.");
  const story = input.operation === "stories.insights";
  if (story && (typeof input.storyId !== "string" || !/^\d{8,30}$/.test(input.storyId)))
    invalid("Informe o ID numérico de um Story próprio.");
  if (!story && input.storyId !== undefined) invalid("Esta operação não recebe Story.");
  const list = ["feed", "post.comments", "stories.list", "media.children", "media.recent", "analytics.recent"].includes(
    input.operation,
  );
  if (
    input.limit !== undefined &&
    (!list ||
      !Number.isInteger(input.limit) ||
      input.limit < 1 ||
      input.limit > (input.operation === "analytics.recent" ? 4 : 50))
  )
    invalid("Limite permitido: 1 a 50 em coleções; analytics recent permite 1 a 4.");
  if (
    input.after !== undefined &&
    (!list || typeof input.after !== "string" || !/^[A-Za-z0-9_=+/-]{1,2048}$/.test(input.after))
  )
    invalid("Cursor inválido. Use somente o nextCursor devolvido pela operação.");
  if (input.operation === "media.children") parseChildrenCursor(input.after, input.postId!);
  else if (input.after && /^RSC\d+_/.test(input.after)) invalid("Este cursor pertence à leitura de carrossel.");
  if (input.remote !== undefined && (input.operation !== "health" || typeof input.remote !== "boolean"))
    invalid("--remote é válido somente em health.");
}
export function failure(error: unknown, operation: string): Json {
  const known = error instanceof AppError;
  return {
    schema: "instagram-thiago-v2/result.v1",
    success: false,
    app: APP_ID,
    op: OPERATIONS.includes(operation as Operation) ? operation : "unknown",
    account: USERNAME,
    error: {
      code: known ? error.code : "INTERNAL_ERROR",
      message: known ? error.message : "Falha interna sanitizada.",
      retryable: known && error.retryable,
      suggestedAction: known && error.exitCode === 2 ? `ravi ${APP_ID} help` : `ravi ${APP_ID} health --json`,
      ...(known && error.providerCode !== undefined ? { providerCode: error.providerCode } : {}),
    },
  };
}
export const numeric = (value: unknown): number | null =>
  typeof value === "number" && Number.isFinite(value) ? value : null;
