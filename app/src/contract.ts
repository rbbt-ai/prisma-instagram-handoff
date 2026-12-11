export const APP_ID = "instagram-prisma";
export const ACCOUNT_ID = "17841420137586049";
export const USERNAME = "prisma.rbbt";
export const CONNECTION = "prisma";
export const API_VERSION = "v22.0";
export const OPERATIONS = ["health", "profile", "feed"] as const;
export type Operation = (typeof OPERATIONS)[number];
export type Invocation = { operation: Operation; limit?: number; after?: string; remote?: boolean };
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
  if (Object.keys(input).some((k) => !["operation", "limit", "after", "remote"].includes(k)))
    invalid("Campo não reconhecido.");
  const list = input.operation === "feed";
  if (input.limit !== undefined && (!list || !Number.isInteger(input.limit) || input.limit < 1 || input.limit > 50))
    invalid("Limite permitido: inteiro de 1 a 50 em feed.");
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
    schema: "instagram-prisma/result.v1",
    success: false,
    app: APP_ID,
    op: (OPERATIONS.includes(operation as Operation) || /^campaign\.(status|publish|run|pause)$/.test(operation)) ? operation : "unknown",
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
