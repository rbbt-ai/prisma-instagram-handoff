import { Database } from "bun:sqlite";
import { existsSync, mkdirSync, chmodSync } from "node:fs";
import { join } from "node:path";
import { getRaviStateDir } from "../../../utils/paths.js";
import { ContractError } from "../../../cli/agent-contract.js";
import { getContext } from "../../../cli/context.js";
import { canWithCapabilityContext } from "../../../permissions/provider-runtime.js";
import { getCredentialConnection, recordCredentialAuditEvent } from "../../store.js";
import { readPrismaKeychainToken, INSTAGRAM_SECRET_REF, type InstagramRuntimeServices } from "./runtime.js";
import { AppError, USERNAME } from "./contract.js";
import {
  CampaignApi,
  CampaignStore,
  CAMPAIGN,
  CAPTION,
  DM,
  REPLY,
  validateCampaign,
  publishCampaign,
  runCampaign,
  type CampaignInput,
} from "./campaign.js";
import { resumeCampaign } from "./resume.js";
import { recoverReply } from "./recovery.js";
export interface CampaignServices extends InstagramRuntimeServices {
  database(readonly?: boolean): Database;
  hasDatabase(): boolean;
}
const dir = () => join(getRaviStateDir(), "apps-data", "instagram-prisma");
const databasePath = () => join(dir(), "campaign.sqlite");
const services: CampaignServices = {
  context: () => getContext()?.context ?? null,
  allowed: canWithCapabilityContext,
  connection: () => getCredentialConnection("instagram", "prisma"),
  readSecret: readPrismaKeychainToken,
  audit: recordCredentialAuditEvent,
  http: fetch,
  hasDatabase: () => existsSync(databasePath()),
  database: (readonly = false) => {
    if (readonly) return new Database(databasePath(), { readonly: true });
    mkdirSync(dir(), { recursive: true, mode: 0o700 });
    const db = new Database(databasePath(), { create: true });
    chmodSync(databasePath(), 0o600);
    return db;
  },
};
export async function executeCampaign(input: CampaignInput, execute = false, ports: CampaignServices = services) {
  const op = `credentials instagram-prisma-campaign ${input.action}`;
  let db: Database | undefined;
  try {
    validateCampaign(input);
    const context = ports.context();
    if (
      !context?.agentId ||
      !context.contextId ||
      context.revokedAt ||
      (context.expiresAt && context.expiresAt <= Date.now())
    )
      throw new AppError("CONTEXT_REQUIRED", "Contexto ativo obrigatório.");
    const permission = input.action === "status" ? "read" : "mutate";
    const checks = [[permission, "instagram.prisma", `campaign.${input.action}`]];
    if (["publish", "run", "recover-reply", "resume"].includes(input.action))
      checks.push(["use", "credential", "instagram:prisma"], ["execute", "instagram", "campaign"]);
    for (const [p, type, id] of checks)
      if (!ports.allowed(context, p!, type!, id!))
        throw new AppError("PERMISSION_DENIED", "Contexto sem permissão para a campanha.");
    const audit = (resultStatus: "requested" | "planned" | "succeeded" | "failed", errorCode: string | null = null) =>
      ports.audit({
        provider: "instagram",
        connection: "prisma",
        action: `campaign.${input.action}`,
        actorContextId: context.contextId,
        agentId: context.agentId,
        decision: "allow",
        approvalRequired: false,
        approvalStatus: "not_required",
        resultStatus,
        errorCode,
      });
    audit("requested");
    try {
      if (["publish", "run", "recover-reply", "resume"].includes(input.action)) {
        const connection = ports.connection();
        if (!connection) throw new AppError("AUTH_MISSING", "Conexão ausente.");
        if (connection.status !== "active") throw new AppError("AUTH_DISABLED", "Conexão desativada.");
        if (
          connection.provider !== "instagram" ||
          connection.connection !== "prisma" ||
          connection.backend !== "keychain" ||
          connection.secretRef !== INSTAGRAM_SECRET_REF
        )
          throw new AppError("AUTH_UNAVAILABLE", "Conexão fora do contrato.");
        // Require all scopes even for publishing: its caption promises the DM flow.
        if (!["read", "publish", "comments", "messages"].every((scope) => connection.scopes.includes(scope)))
          throw new AppError(
            "CAMPAIGN_SCOPES_REQUIRED",
            "Operador deve revisar os escopos read, publish, comments e messages da conexão gerenciada.",
          );
        if (!execute) {
          audit("planned");
          return {
            status: "planned" as const,
            account: USERNAME,
            result: {
              campaign: CAMPAIGN,
              action: input.action,
              ...(input.action === "recover-reply"
                ? {
                    commentId: input.commentId,
                    receiptSha256: input.receiptSha256,
                    dmDelivered: true,
                    reply: REPLY,
                    maxPosts: 1,
                    sendsDM: false,
                    keepsPaused: true,
                  }
                : {}),
              ...(input.action === "resume" ? { mediaId: input.mediaId, sendsDM: false, requests: 0 } : {}),
              caption: CAPTION,
              dm: DM,
              reply: REPLY,
              secretResolved: false,
              requests: 0,
            },
          };
        }
      }
      if (input.action === "status" && !ports.hasDatabase()) {
        audit("succeeded");
        return {
          status: "executed" as const,
          account: USERNAME,
          result: { campaign: CAMPAIGN, status: "unpublished", enabled: false },
        };
      }
      db = ports.database(input.action === "status");
      const store = new CampaignStore(db, input.action !== "status");
      let result: Record<string, any>;
      if (input.action === "status") result = store.status();
      else if (input.action === "resume") result = await resumeCampaign(store, input.mediaId!);
      else if (input.action === "pause")
        result = await store.locked(async () => {
          db!.run("UPDATE campaign SET enabled=0 WHERE id=?", [CAMPAIGN]);
          return store.status();
        });
      else {
        let token: string;
        try {
          token = await ports.readSecret(INSTAGRAM_SECRET_REF);
        } catch {
          throw new AppError("AUTH_UNAVAILABLE", "Credencial indisponível.");
        }
        if (!/^[A-Za-z0-9_.-]{20,8192}$/.test(token)) throw new AppError("AUTH_UNAVAILABLE", "Credencial inválida.");
        const api = new CampaignApi(token, ports.http);
        token = "";
        result =
          input.action === "publish"
            ? await publishCampaign(store, api, input.imageUrl!)
            : input.action === "recover-reply"
              ? await recoverReply(store, api, input, context.contextId)
              : await runCampaign(store, api);
        result = { ...result, requests: api.requests };
      }
      audit("succeeded");
      return { status: "executed" as const, account: USERNAME, result };
    } catch (error) {
      audit("failed", error instanceof AppError ? error.code : "INTERNAL_ERROR");
      throw error;
    }
  } catch (error) {
    if (error instanceof AppError)
      throw new ContractError(op, error.code, error.message, error.code === "INVALID_ARGUMENT" ? 2 : error.exitCode);
    throw new ContractError(
      op,
      "CAMPAIGN_FAILED",
      "Falha sanitizada da campanha; consulte o estado antes de repetir.",
      1,
    );
  } finally {
    db?.close();
  }
}
