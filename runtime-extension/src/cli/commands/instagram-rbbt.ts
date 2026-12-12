import "reflect-metadata";
import { z } from "zod";
import { runInstagramRead } from "../../credentials/providers/instagram-rbbt/runtime.js";
import { ACCOUNT_ID, API_VERSION, USERNAME } from "../../credentials/providers/instagram-rbbt/contract.js";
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
        period: z.enum(["current_at_collection", "provider_media_lifetime"]),
        requests: z.number().int().min(1).max(20),
      })
      .strict(),
  })
  .strict();
export const rbbtReadReturnSchema = z.discriminatedUnion("status", [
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
  name: "credentials.instagram-rbbt",
  description: "Execute bounded Instagram reads through the credential broker for @rbbtlab",
  scope: "open",
})
export class InstagramRbbtCommands {
  constructor(private readonly executeRead = runInstagramRead) {}

  @Command({
    name: "read",
    remoteTimeoutMs: 60_000,
    description: "Read the fixed authorized Instagram account without returning credentials",
    helpAfter: `
USE WHEN: The instagram-rbbt Ravi App needs one authenticated read through its delegated context.
DO NOT USE: Provisioning, other accounts, arbitrary URLs, publishing, messages, ads or secret extraction.
EXAMPLES:
  ravi credentials instagram-rbbt read --params-json '{"operation":"profile"}' --dry-run --json
  ravi credentials instagram-rbbt read --params-json '{"operation":"feed","limit":5}' --json
INPUT: health, profile, feed, post.last, post.comments, post.insights, overview; feed/comments limits 1-50; postId is required for comments/insights. Use returned nextCursor only. No Stories or ads.
OUTPUT: status, dryRun, secretResolved and result with data and collection provenance. Missing metrics stay null.
SAFETY: GET-only; requires read:instagram.rbbt:read, use:credential:instagram:rbbt and execute:instagram:read. Dry-run never resolves a secret or calls Meta.
RECOVERY: AUTH_UNAVAILABLE requires checking the managed backend on the host; never paste credentials in chat. CLI-only provisioning remains unchanged.
SOURCES: credentials/broker; apps/builder; Meta Graph API v22.0; rbbt-app/docs/SPEC.md.
`,
  })
  @CommandAccess({ kind: "read", resource: "instagram.rbbt", action: "read", risk: "medium" })
  @Returns(rbbtReadReturnSchema)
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
