import { CONNECTION, AppError, validateInvocation, type Invocation, type Json } from "./contract.js";
import { MetaReadAdapter, type Transport } from "./meta-read.js";

export type BrokerCaller = { contextId: string; agentId: string };
export type ActionPolicyDecision = {
  allowed: boolean;
  effect: "read" | "write" | "destructive";
  approval: { required: boolean; satisfied: boolean };
};
export type BrokerPorts = {
  identity(): Promise<BrokerCaller>;
  allowed(permission: string, objectType: string, objectId: string): Promise<boolean>;
  connection(): Promise<{ provider: string; connection: string; status: string; scopes: string[] } | null>;
  // Host-owned decision for this exact invocation and caller. The host must
  // resolve any approval from trusted runtime state, never from app arguments.
  policy(input: Readonly<Invocation>, caller: BrokerCaller): Promise<ActionPolicyDecision>;
  resolveSecret(): Promise<string>;
  audit(event: Json): Promise<void>;
  http: Transport;
};

// Integration target for Ravi credentials broker. No public secret-returning API.
// The runtime binds these ports to its existing identity, policy, store and backend.
export async function executeInstagramRead(input: Invocation, ports: BrokerPorts): Promise<Json> {
  return runInstagramRead(input, ports, false);
}

export async function planInstagramRead(input: Invocation, ports: BrokerPorts): Promise<Json> {
  return runInstagramRead(input, ports, true);
}

async function runInstagramRead(input: Invocation, ports: BrokerPorts, dryRun: boolean): Promise<Json> {
  validateInvocation(input);
  const invocation = Object.freeze({ ...input });
  const caller = await ports.identity();
  if (!caller.contextId || !caller.agentId) throw new AppError("CONTEXT_REQUIRED", "Contexto Ravi obrigatório.");
  const audit = {
    provider: "instagram",
    connection: CONNECTION,
    action: "read",
    operation: invocation.operation,
    actorContextId: caller.contextId,
    agentId: caller.agentId,
    dryRun,
  };
  await ports.audit({ ...audit, resultStatus: "requested" });
  try {
    for (const [permission, type, id] of [
      ["use", "credential", `instagram:${CONNECTION}`],
      ["execute", "instagram", "read"],
    ]) {
      if (!(await ports.allowed(permission!, type!, id!)))
        throw new AppError("PERMISSION_DENIED", "O contexto não permite esta conexão ou ação.");
    }
    const connection = await ports.connection();
    if (!connection) throw new AppError("AUTH_MISSING", "Configure a conexão gerenciada do app.");
    if (connection.provider !== "instagram" || connection.connection !== CONNECTION)
      throw new AppError("ACCOUNT_MISMATCH", "Conexão diferente da autorizada.");
    if (connection.status !== "active") throw new AppError("AUTH_DISABLED", "A conexão gerenciada está desativada.");
    if (!connection.scopes.includes("read"))
      throw new AppError("PERMISSION_DENIED", "Conexão sem o escopo de leitura do app.");
    let policy: ActionPolicyDecision;
    try {
      policy = await ports.policy(invocation, caller);
    } catch {
      throw new AppError("POLICY_UNAVAILABLE", "A política nativa da ação não pôde ser verificada.");
    }
    if (
      !policy ||
      typeof policy.allowed !== "boolean" ||
      !policy.approval ||
      typeof policy.approval.required !== "boolean" ||
      typeof policy.approval.satisfied !== "boolean"
    ) {
      throw new AppError("POLICY_UNAVAILABLE", "A política nativa da ação não pôde ser verificada.");
    }
    if (!policy.allowed || policy.effect !== "read")
      throw new AppError("POLICY_DENIED", "A política nativa não autoriza esta ação de leitura.");
    if (dryRun) {
      await ports.audit({
        ...audit,
        resultStatus: "planned",
        approvalRequired: policy.approval.required,
        approvalSatisfied: policy.approval.satisfied,
      });
      return {
        status: "planned",
        dryRun: true,
        secretResolved: false,
        invocation,
        approval: policy.approval,
        result: null,
      };
    }
    if (policy.approval.required && !policy.approval.satisfied)
      throw new AppError(
        "APPROVAL_REQUIRED",
        "A política nativa exige uma aprovação válida para esta leitura.",
        false,
        3,
      );
    let secret: string;
    try {
      secret = await ports.resolveSecret();
    } catch {
      throw new AppError("AUTH_UNAVAILABLE", "A credencial gerenciada não pôde ser resolvida.");
    }
    let adapter: MetaReadAdapter;
    try {
      adapter = new MetaReadAdapter(secret, ports.http);
    } finally {
      secret = "";
    }
    const result = await adapter.execute(invocation);
    await ports.audit({ ...audit, resultStatus: "succeeded" });
    return result;
  } catch (error) {
    await ports.audit({
      ...audit,
      resultStatus: "failed",
      errorCode: error instanceof AppError ? error.code : "INTERNAL_ERROR",
    });
    throw error;
  }
}
