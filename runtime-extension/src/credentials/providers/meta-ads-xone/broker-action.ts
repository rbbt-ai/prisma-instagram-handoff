import { AppError, validateInvocation, type Invocation, type Json } from "./contract.js";
import { readAds, type Transport } from "./meta-read.js";
export type BrokerPorts = {
  identity(): Promise<{ contextId: string; agentId: string }>;
  allowed(permission: string, type: string, id: string): Promise<boolean>;
  connection(): Promise<{ provider: string; connection: string; status: string; scopes: string[] } | null>;
  resolveSecret(): Promise<string>;
  audit(event: Json): Promise<void>;
  http: Transport;
};
export async function executeAdsRead(input: Invocation, ports: BrokerPorts, dryRun = false): Promise<Json> {
  validateInvocation(input);
  const invocation = Object.freeze({ ...input });
  const caller = await ports.identity();
  if (!caller.contextId || !caller.agentId) throw new AppError("CONTEXT_REQUIRED");
  const audit = { provider: "meta-ads", connection: "xone", action: `read.${input.operation}`, ...caller, dryRun };
  await ports.audit({ ...audit, resultStatus: "requested" });
  try {
    for (const [permission, type, id] of [
      ["use", "credential", "meta-ads:xone"],
      ["execute", "meta-ads", "read"],
      ["read", "meta.ads-xone", "read"],
    ]) {
      if (!(await ports.allowed(permission!, type!, id!))) throw new AppError("PERMISSION_DENIED");
    }
    const c = await ports.connection();
    if (!c) throw new AppError("AUTH_MISSING");
    if (c.provider !== "meta-ads" || c.connection !== "xone") throw new AppError("ACCOUNT_MISMATCH");
    if (c.status !== "active") throw new AppError("AUTH_DISABLED");
    if (!Array.isArray(c.scopes) || !c.scopes.includes("ads_read")) throw new AppError("PERMISSION_DENIED");
    // Host-owned fixed allowlist: all invocations are bounded GETs, without external writes.
    if (dryRun) {
      await ports.audit({ ...audit, resultStatus: "planned" });
      return { status: "planned", dryRun: true, secretResolved: false, result: null };
    }
    let secret: string;
    try {
      secret = await ports.resolveSecret();
    } catch {
      throw new AppError("AUTH_UNAVAILABLE");
    }
    let result: Json;
    try {
      result = await readAds(invocation, secret, ports.http);
    } finally {
      secret = "";
    }
    await ports.audit({ ...audit, resultStatus: "succeeded" });
    return { status: "executed", dryRun: false, secretResolved: true, result };
  } catch (e) {
    await ports.audit({
      ...audit,
      resultStatus: "failed",
      errorCode: e instanceof AppError ? e.code : "INTERNAL_ERROR",
    });
    throw e instanceof AppError ? e : new AppError("INTERNAL_ERROR");
  }
}
