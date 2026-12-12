import { createHash } from "node:crypto";
export const ACCOUNT_ID = "act_648200324708229";
export const NUMERIC_ACCOUNT_ID = "648200324708229";
export const API_VERSION = "v25.0";
export const OPERATIONS = ["health", "account", "campaigns", "adsets", "ads", "insights"] as const;
export type Operation = (typeof OPERATIONS)[number];
export type Json = Record<string, any>;
export type Invocation = {
  operation: Operation;
  limit?: number;
  after?: string;
  since?: string;
  until?: string;
  level?: "account" | "campaign" | "adset" | "ad";
};
export const MESSAGES: Record<string, string> = {
  INVALID_ARGUMENT: "Use operação/limite/datas válidos; consulte ravi ads-xone help.",
  CONTEXT_REQUIRED: "Contexto Ravi ativo obrigatório.",
  PERMISSION_DENIED: "O contexto não permite a conexão ou leitura de anúncios.",
  AUTH_MISSING: "Cadastre a conexão gerenciada meta-ads:xone no terminal do operador.",
  AUTH_DISABLED: "A conexão meta-ads:xone está desativada.",
  AUTH_UNAVAILABLE: "A credencial gerenciada não pôde ser resolvida.",
  AUTH_INVALID: "A credencial gerenciada tem formato inválido.",
  AUTH_EXPIRED: "Renove a conexão meta-ads:xone no terminal do operador.",
  ACCOUNT_MISMATCH: "A resposta não pertence à conta de anúncios autorizada.",
  PROVIDER_PERMISSION_DENIED: "A Meta recusou acesso; confira ads_read e acesso à conta X-One.",
  PROVIDER_REQUEST_FAILED: "A Meta recusou a consulta; confira o contrato e reduza a janela.",
  PROVIDER_RESPONSE_INVALID: "Resposta da Meta fora do contrato esperado.",
  PROVIDER_CURSOR_INVALID: "Cursor inválido; reinicie a consulta sem --after.",
  RATE_OR_SERVICE_LIMIT: "A Meta limitou ou não concluiu a consulta. Não houve repetição automática.",
  TIMEOUT: "Consulta excedeu o prazo. Não houve repetição automática.",
  NETWORK_ERROR: "A Meta não respondeu à consulta.",
  BROKER_ADAPTER_UNAVAILABLE: "Ative o adaptador meta-ads-xone antes das leituras reais.",
  BROKER_RESPONSE_INVALID: "O broker não devolveu evidência válida da conta e consulta.",
  RAVI_ACTION_DENIED: "O Ravi recusou ou não concluiu a operação.",
  INTERNAL_ERROR: "Falha interna na consulta de anúncios.",
};
export class AppError extends Error {
  readonly retryable: boolean;
  constructor(
    public code: string,
    public exitCode = code === "INVALID_ARGUMENT" ? 2 : 1,
  ) {
    super(MESSAGES[code] ?? MESSAGES.INTERNAL_ERROR);
    this.retryable = ["TIMEOUT", "NETWORK_ERROR", "RATE_OR_SERVICE_LIMIT"].includes(code);
  }
}
export const object = (v: unknown): v is Json => !!v && typeof v === "object" && !Array.isArray(v);
export const date = (v: unknown): v is string =>
  typeof v === "string" &&
  /^\d{4}-\d{2}-\d{2}$/.test(v) &&
  Number.isFinite(Date.parse(v)) &&
  new Date(v).toISOString().slice(0, 10) === v;
export function queryKey(i: Invocation): string {
  return createHash("sha256")
    .update(
      JSON.stringify([
        ACCOUNT_ID,
        API_VERSION,
        i.operation,
        i.limit ?? 25,
        i.level ?? "account",
        i.since ?? null,
        i.until ?? null,
      ]),
    )
    .digest("hex");
}
export function decodeCursor(cursor: string, i: Invocation): string {
  try {
    if (!/^AX1_[A-Za-z0-9_-]{1,4096}$/.test(cursor)) throw 0;
    const raw = Buffer.from(cursor.slice(4), "base64url");
    if (raw.toString("base64url") !== cursor.slice(4)) throw 0;
    const p = JSON.parse(raw.toString("utf8"));
    if (!object(p) || Object.keys(p).sort().join(",") !== "after,key" || p.key !== queryKey(i) || !safeAfter(p.after))
      throw 0;
    return p.after;
  } catch {
    throw new AppError("PROVIDER_CURSOR_INVALID");
  }
}
export const safeAfter = (v: unknown): v is string => typeof v === "string" && /^[A-Za-z0-9_=-]{1,2048}$/.test(v);
export const encodeCursor = (after: string, i: Invocation) =>
  "AX1_" + Buffer.from(JSON.stringify({ key: queryKey(i), after })).toString("base64url");
export function validateInvocation(value: unknown, now = Date.now()): asserts value is Invocation {
  if (!object(value) || !(OPERATIONS as readonly string[]).includes(value.operation))
    throw new AppError("INVALID_ARGUMENT");
  const list = !["health", "account"].includes(value.operation);
  const fields = [
    "operation",
    ...(list ? ["limit", "after"] : []),
    ...(value.operation === "insights" ? ["since", "until", "level"] : []),
  ];
  if (Object.keys(value).some((k) => !fields.includes(k))) throw new AppError("INVALID_ARGUMENT");
  if (value.limit !== undefined && (!Number.isInteger(value.limit) || value.limit < 1 || value.limit > 50))
    throw new AppError("INVALID_ARGUMENT");
  if (value.operation === "insights") {
    if (!date(value.since) || !date(value.until) || value.since > value.until) throw new AppError("INVALID_ARGUMENT");
    const end = Date.parse(value.until),
      start = Date.parse(value.since),
      today = Date.parse(new Date(now).toISOString().slice(0, 10));
    if (
      end > today ||
      today - start > 90 * 86400000 ||
      end - start >= 31 * 86400000 ||
      (value.level !== undefined && !["account", "campaign", "adset", "ad"].includes(value.level))
    )
      throw new AppError("INVALID_ARGUMENT");
  }
  if (value.after !== undefined) {
    if (typeof value.after !== "string") throw new AppError("INVALID_ARGUMENT");
    decodeCursor(value.after, value as Invocation);
  }
}
