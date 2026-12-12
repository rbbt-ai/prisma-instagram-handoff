export const APP_ID = "instagram-rbbt";
export const ACCOUNT_ID = "17841456506450612";
export const PAGE_ID = "676784462179945";
export const USERNAME = "rbbtlab";
export const CONNECTION = "rbbt";
export const API_VERSION = "v22.0";
export const OPERATIONS = [
  "health",
  "profile",
  "feed",
  "post.last",
  "post.comments",
  "post.insights",
  "overview",
] as const;
export type Operation = (typeof OPERATIONS)[number];
export type Invocation = { operation: Operation; postId?: string; limit?: number; after?: string; remote?: boolean };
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
export function validateInvocation(input: Invocation): void {
  if (!input || typeof input !== "object" || Array.isArray(input)) invalid("Informe uma invocação estruturada.");
  if (!OPERATIONS.includes(input.operation)) invalid("Operação desconhecida. Consulte o help do app.");
  if (Object.keys(input).some((k) => !["operation", "postId", "limit", "after", "remote"].includes(k)))
    invalid("Campo não reconhecido.");
  const post = ["post.comments", "post.insights"].includes(input.operation);
  if (post && (typeof input.postId !== "string" || !/^\d{8,30}$/.test(input.postId)))
    invalid("Informe o ID numérico de uma publicação própria.");
  if (!post && input.postId !== undefined) invalid("Esta operação não recebe publicação.");
  const list = ["feed", "post.comments"].includes(input.operation);
  if (input.limit !== undefined && (!list || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50))
    invalid("Limite permitido: inteiro de 1 a 50 em feed e comentários.");
  if (
    input.after !== undefined &&
    (!list || typeof input.after !== "string" || !/^[A-Za-z0-9_=+/-]{1,2048}$/.test(input.after))
  )
    invalid("Cursor inválido. Use somente o nextCursor devolvido pela operação.");
  if (input.remote !== undefined && (input.operation !== "health" || typeof input.remote !== "boolean"))
    invalid("--remote é válido somente em health.");
}
export function failure(error: unknown, operation: string): Json {
  const known = error instanceof AppError;
  return {
    schema: "instagram-rbbt/result.v1",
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
