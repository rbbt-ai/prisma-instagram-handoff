import "reflect-metadata";
import { z } from "zod";
import { runInstagramRead } from "../../credentials/providers/instagram-thiago-v2/runtime.js";
import { ACCOUNT_ID, API_VERSION, USERNAME } from "../../credentials/providers/instagram-thiago-v2/contract.js";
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
        period: z.enum([
          "current_at_collection",
          "provider_media_lifetime",
          "requested_range",
          "provider_demographic_timeframe",
          "media_lifetime_for_publication_window",
        ]),
        requests: z.number().int().min(1).max(20),
      })
      .strict(),
  })
  .strict();
export const instagramReadReturnSchema = z.discriminatedUnion("status", [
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
  name: "credentials.instagram-thiago-v2",
  description: "Execute bounded Instagram reads through the credential broker for @thiago_freire",
  scope: "open",
})
export class InstagramThiagoV2Commands {
  constructor(private readonly executeRead = runInstagramRead) {}

  @Command({
    name: "read",
    remoteTimeoutMs: 60_000,
    description: "Read the fixed authorized Instagram account without returning credentials",
    helpAfter: `
USE WHEN: The instagram-thiago-v2 Ravi App needs one authenticated read through its delegated context.
DO NOT USE: Provisioning, other accounts, arbitrary URLs, publishing, messages, ads or secret extraction.
EXAMPLES:
  ravi credentials instagram-thiago-v2 read --params-json '{"operation":"profile"}' --dry-run --json
  ravi credentials instagram-thiago-v2 read --params-json '{"operation":"feed","limit":5}' --json
INPUT: health, profile, feed, post.last, post.comments, post.insights, overview, stories.list, stories.insights, account.insights, audience.followers, media.details, media.children, audience.insights, media.recent, analytics.recent; list limits 1-50; use returned nextCursor only. Stories insights uses storyId, not postId. Stories list covers currently available media, not an archive.
DEMOGRAPHICS: audience.insights uses audience followers|engaged, breakdown country|city|age|gender, timeframe this_month|this_week. Aggregated categories, at most 45, never a full audience census.
RECENT: media.recent filters one feed page by publication timestamps; analytics.recent permits 1-4 posts, with three media-lifetime metrics per post. The range is not an interaction-time filter.
RANGES: account.insights, audience.followers, media.recent and analytics.recent require since/until YYYY-MM-DD UTC, a 1-30 day range within the past 90 days. media.details/media.children require postId; children requires an owned carousel.
OUTPUT: status, dryRun, secretResolved and result with data and collection provenance. Missing metrics stay null.
SAFETY: GET-only; requires read:instagram.thiago-v2:read, use:credential:instagram:thiago-v2 and execute:instagram:read. Dry-run never resolves a secret or calls Meta.
RECOVERY: AUTH_UNAVAILABLE requires checking the managed backend on the host; never paste credentials in chat. CLI-only provisioning remains unchanged.
SOURCES: credentials/broker; apps/builder; Meta Graph API v22.0; app/docs/SPEC.md.
`,
  })
  @CommandAccess({ kind: "read", resource: "instagram.thiago-v2", action: "read", risk: "medium" })
  @Returns(instagramReadReturnSchema)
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
