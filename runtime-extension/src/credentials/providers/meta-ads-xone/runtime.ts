import { spawn } from "bun";
import { ContractError } from "../../../cli/agent-contract.js";
import { getContext } from "../../../cli/context.js";
import { canWithCapabilityContext } from "../../../permissions/provider-runtime.js";
import type { ContextRecord } from "../../../router/router-db.js";
import { collectInstagramKeychainRead } from "../../instagram-keychain-read.js";
import { getCredentialConnection, recordCredentialAuditEvent } from "../../store.js";
import type { CredentialAuditEventInput, CredentialConnectionRecord } from "../../types.js";
import { executeAdsRead, type BrokerPorts } from "./broker-action.js";
import { AppError, validateInvocation, type Invocation } from "./contract.js";
import type { Transport } from "./meta-read.js";
export const ADS_SECRET_REF = "keychain:ravi.credentials/meta-ads:xone";
export const ADS_READ_OP = "credentials meta-ads-xone read";
export interface AdsRuntimeServices {
  context(): ContextRecord | null;
  allowed(context: ContextRecord, permission: string, type: string, id: string): boolean;
  connection(): CredentialConnectionRecord | null;
  readSecret(ref: string): Promise<string>;
  audit(event: CredentialAuditEventInput): void;
  http: Transport;
}
// Internal only: fixed reader/backend coordinate; never a CLI secret-returning action.
async function readAdsSecret(ref: string): Promise<string> {
  if (ref !== ADS_SECRET_REF) throw new Error("CREDENTIAL_BACKEND_UNAVAILABLE");
  return collectInstagramKeychainRead(() =>
    spawn(["/usr/bin/security", "find-generic-password", "-a", "meta-ads:xone", "-s", "ravi.credentials", "-w"], {
      stdin: "ignore",
      stdout: "pipe",
      stderr: "ignore",
      env: { PATH: "/usr/bin:/bin", HOME: process.env.HOME ?? "" },
    }),
  );
}
const services: AdsRuntimeServices = {
  context: () => getContext()?.context ?? null,
  allowed: canWithCapabilityContext,
  connection: () => getCredentialConnection("meta-ads", "xone"),
  readSecret: readAdsSecret,
  audit: recordCredentialAuditEvent,
  http: fetch,
};
export async function runAdsRead(paramsJson: string | undefined, dryRun = false, ports = services) {
  try {
    let invocation: Invocation;
    try {
      if (!paramsJson || Buffer.byteLength(paramsJson) > 8192) throw new AppError("INVALID_ARGUMENT");
      invocation = JSON.parse(paramsJson);
      validateInvocation(invocation);
    } catch (error) {
      throw error instanceof AppError ? error : new AppError("INVALID_ARGUMENT");
    }
    const context = ports.context();
    const now = Date.now();
    if (
      !context?.agentId ||
      !context.contextId ||
      (context.revokedAt && context.revokedAt <= now) ||
      (context.expiresAt && context.expiresAt <= now)
    )
      throw new AppError("CONTEXT_REQUIRED");
    const connection = () => {
      const c = ports.connection();
      if (c && (c.backend !== "keychain" || c.secretRef !== ADS_SECRET_REF)) throw new AppError("AUTH_UNAVAILABLE");
      return c;
    };
    const adapter: BrokerPorts = {
      identity: async () => ({ contextId: context.contextId, agentId: context.agentId! }),
      allowed: async (permission, type, id) => ports.allowed(context, permission, type, id),
      connection: async () => connection(),
      resolveSecret: async () => {
        const c = connection();
        if (
          !c ||
          c.provider !== "meta-ads" ||
          c.connection !== "xone" ||
          c.status !== "active" ||
          !c.scopes.includes("ads_read")
        )
          throw new AppError("AUTH_UNAVAILABLE");
        return ports.readSecret(ADS_SECRET_REF);
      },
      audit: async (event) =>
        ports.audit({
          provider: "meta-ads",
          connection: "xone",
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
    return await executeAdsRead(invocation, adapter, dryRun);
  } catch (e) {
    const error = e instanceof AppError ? e : new AppError("INTERNAL_ERROR");
    throw new ContractError(ADS_READ_OP, error.code, error.message, error.exitCode, { retryable: error.retryable });
  }
}
