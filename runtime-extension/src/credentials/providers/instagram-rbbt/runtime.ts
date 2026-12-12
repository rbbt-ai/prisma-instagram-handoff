import { ContractError } from "../../../cli/agent-contract.js";
import { getContext } from "../../../cli/context.js";
import { canWithCapabilityContext } from "../../../permissions/provider-runtime.js";
import type { ContextRecord } from "../../../router/router-db.js";
import { spawn } from "bun";
import { collectInstagramKeychainRead } from "../../instagram-keychain-read.js";
import { getCredentialConnection, recordCredentialAuditEvent } from "../../store.js";
import type { CredentialAuditEventInput, CredentialConnectionRecord } from "../../types.js";
import { executeInstagramRead, planInstagramRead, type BrokerPorts } from "./broker-action.js";
import { ACCOUNT_ID, PAGE_ID, USERNAME, AppError, validateInvocation, type Invocation } from "./contract.js";
import type { Transport } from "./meta-read.js";

export const INSTAGRAM_SECRET_REF = "keychain:ravi.credentials/instagram:rbbt";
export async function readRbbtKeychainToken(ref: string): Promise<string> {
  if (ref !== INSTAGRAM_SECRET_REF) throw new Error("CREDENTIAL_BACKEND_UNAVAILABLE");
  return collectInstagramKeychainRead(() =>
    spawn(["/usr/bin/security", "find-generic-password", "-a", "instagram:rbbt", "-s", "ravi.credentials", "-w"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "" },
    }),
  );
}

export const INSTAGRAM_READ_OP = "credentials instagram-rbbt read";
export interface InstagramRuntimeServices {
  context(): ContextRecord | null;
  allowed(context: ContextRecord, permission: string, type: string, id: string): boolean;
  connection(): CredentialConnectionRecord | null;
  readSecret(ref: string): Promise<string>;
  audit(event: CredentialAuditEventInput): void;
  http: Transport;
}

const services: InstagramRuntimeServices = {
  context: () => getContext()?.context ?? null,
  allowed: canWithCapabilityContext,
  connection: () => getCredentialConnection("instagram", "rbbt"),
  readSecret: readRbbtKeychainToken,
  audit: recordCredentialAuditEvent,
  http: fetch,
};

/** Dedicated provider action; the generic credential lifecycle/exec commands
 * retain @CliOnly. No caller-supplied provider, connection, endpoint or secret.
 * All secret resolution occurs here, inside the broker, after authorization.
 */
export async function runInstagramRead(paramsJson: string | undefined, dryRun = false, ports = services) {
  try {
    let invocation: Invocation;
    try {
      if (!paramsJson || Buffer.byteLength(paramsJson) > 4096) throw new Error("Invalid payload");
      invocation = JSON.parse(paramsJson);
      validateInvocation(invocation);
    } catch {
      throw new ContractError(
        INSTAGRAM_READ_OP,
        "INVALID_ARGUMENT",
        "Informe uma leitura Instagram válida em --params-json.",
        2,
      );
    }
    const context = ports.context();
    const now = Date.now();
    if (
      !context?.agentId ||
      !context.contextId ||
      (context.revokedAt && context.revokedAt <= now) ||
      (context.expiresAt && context.expiresAt <= now)
    ) {
      throw new ContractError(INSTAGRAM_READ_OP, "CONTEXT_REQUIRED", "Contexto Ravi ativo obrigatório.", 1);
    }
    if (!ports.allowed(context, "read", "instagram.rbbt", "read"))
      throw new ContractError(INSTAGRAM_READ_OP, "PERMISSION_DENIED", "Contexto sem permissão para esta leitura.", 1);
    const adapterPorts: BrokerPorts = {
      identity: async () => ({ contextId: context.contextId, agentId: context.agentId! }),
      allowed: async (permission, type, id) => ports.allowed(context, permission, type, id),
      connection: async () => {
        const record = ports.connection();
        if (record && (record.backend !== "keychain" || record.secretRef !== INSTAGRAM_SECRET_REF)) {
          throw new AppError("AUTH_UNAVAILABLE", "A conexão gerenciada não corresponde ao backend esperado.");
        }
        return record;
      },
      // Exhaustively validated bounded GET operations on one fixed account.
      // This policy does not reclassify generic provider action names.
      policy: async () => ({ allowed: true, effect: "read", approval: { required: false, satisfied: false } }),
      resolveSecret: async () => {
        const connection = ports.connection();
        if (
          !connection ||
          connection.provider !== "instagram" ||
          connection.connection !== "rbbt" ||
          connection.backend !== "keychain" ||
          connection.status !== "active" ||
          !connection.scopes.includes("read") ||
          connection.secretRef !== INSTAGRAM_SECRET_REF
        ) {
          throw new Error("Connection unavailable");
        }
        const token = await ports.readSecret(connection.secretRef);
        if (!/^[A-Za-z0-9_.-]{20,8192}$/.test(token)) throw new Error("Invalid managed token");
        return JSON.stringify({ accessToken: token, accountId: ACCOUNT_ID, pageId: PAGE_ID, username: USERNAME });
      },
      audit: async (event) =>
        ports.audit({
          provider: "instagram",
          connection: "rbbt",
          action: `read.${invocation.operation}`,
          actorContextId: context.contextId,
          agentId: context.agentId,
          decision: event.errorCode === "PERMISSION_DENIED" ? "deny" : "allow",
          approvalRequired: false,
          approvalStatus: "not_required",
          resultStatus: event.resultStatus,
          errorCode: event.errorCode ?? null,
        }),
      http: ports.http,
    };
    if (dryRun) {
      await planInstagramRead(invocation, adapterPorts);
      return { status: "planned" as const, dryRun: true as const, secretResolved: false as const, result: null };
    }
    const result = await executeInstagramRead(invocation, adapterPorts);
    return { status: "executed" as const, dryRun: false as const, secretResolved: true as const, result };
  } catch (error) {
    if (error instanceof ContractError) throw error;
    if (error instanceof AppError)
      throw new ContractError(INSTAGRAM_READ_OP, error.code, error.message, error.exitCode, {
        retryable: error.retryable,
      });
    throw new ContractError(
      INSTAGRAM_READ_OP,
      "CREDENTIAL_EXECUTION_FAILED",
      "Não foi possível concluir a leitura gerenciada.",
      1,
    );
  }
}
