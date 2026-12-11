import "reflect-metadata";
import { z } from "zod";
import { runInstagramRead } from "../../credentials/providers/instagram-prisma/runtime.js";
import { ACCOUNT_ID, API_VERSION, USERNAME } from "../../credentials/providers/instagram-prisma/contract.js";
import { Command, CommandAccess, Group, Option, Returns } from "../decorators.js";
import { jsonObjectSchema } from "../return-schemas.js";

const resultSchema = z
  .object({
    data: jsonObjectSchema,
    provenance: z
      .object({
        provider: z.literal("meta"),
        apiVersion: z.literal(API_VERSION),
        account: z.literal(USERNAME),
        accountId: z.literal(ACCOUNT_ID),
        collectionStartedAt: z.string(),
        collectedAt: z.string(),
        period: z.literal("current_at_collection"),
        requests: z.number().int().min(1).max(4),
      })
      .strict(),
  })
  .strict();
export const prismaReadReturnSchema = z.discriminatedUnion("status", [
  z
    .object({
      status: z.literal("planned"),
      dryRun: z.literal(true),
      secretResolved: z.literal(false),
      result: z.null(),
    })
    .strict(),
  z
    .object({
      status: z.literal("executed"),
      dryRun: z.literal(false),
      secretResolved: z.literal(true),
      result: resultSchema,
    })
    .strict(),
]);

@Group({
  name: "credentials.instagram-prisma",
  description: "Execute bounded Instagram reads through the credential broker for @prisma.rbbt",
  scope: "open",
})
export class InstagramPrismaCommands {
  constructor(private readonly executeRead = runInstagramRead) {}

  @Command({
    name: "read",
    remoteTimeoutMs: 60_000,
    description: "Read the fixed authorized Instagram account without returning credentials",
    helpAfter: `
USE WHEN: The instagram-prisma Ravi App needs one authenticated read through its delegated context.
DO NOT USE: Provisioning, other accounts, arbitrary URLs, publishing, messages, ads or secret extraction.
EXAMPLES:
  ravi credentials instagram-prisma read --params-json '{"operation":"profile"}' --dry-run --json
  ravi credentials instagram-prisma read --params-json '{"operation":"feed","limit":5}' --json
INPUT: health, profile, feed; feed limits 1-50, default 3. Use returned nextCursor only. No Stories or ads.
OUTPUT: status, dryRun, secretResolved and result with data and collection provenance. Missing metrics stay null.
SAFETY: GET-only; requires read:instagram.prisma:read, use:credential:instagram:prisma and execute:instagram:read. Dry-run never resolves a secret or calls Meta.
RECOVERY: AUTH_UNAVAILABLE requires checking the managed backend on the host; never paste credentials in chat. CLI-only provisioning remains unchanged.
SOURCES: credentials/broker; apps/builder; Meta Graph API v22.0; rbbt-app/docs/SPEC.md.
`,
  })
  @CommandAccess({ kind: "read", resource: "instagram.prisma", action: "read", risk: "medium" })
  @Returns(prismaReadReturnSchema)
  async read(
    @Option({ flags: "--params-json <json>", description: "A validated read invocation for the fixed account" })
    paramsJson?: string,
    @Option({
      flags: "--dry-run",
      description: "Validate context, permission, connection and policy without credentials or network",
    })
    dryRun?: boolean,
    @Option({ flags: "--json", description: "Print the stable JSON response" }) asJson?: boolean,
  ) {
    const result = await this.executeRead(paramsJson, dryRun === true);
    if (asJson) console.log(JSON.stringify(result, null, 2));
    return result;
  }
}
