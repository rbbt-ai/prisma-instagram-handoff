import "reflect-metadata";
import { z } from "zod";
import { runAdsRead } from "../../credentials/providers/meta-ads-xone/runtime.js";
import { ACCOUNT_ID, API_VERSION } from "../../credentials/providers/meta-ads-xone/contract.js";
import { Command, CommandAccess, Group, Option, Returns } from "../decorators.js";
import { jsonObjectSchema } from "../return-schemas.js";
export const adsReadReturnSchema = z.discriminatedUnion("status", [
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
      result: z
        .object({
          data: jsonObjectSchema,
          provenance: z
            .object({
              provider: z.literal("meta"),
              apiVersion: z.literal(API_VERSION),
              effectiveApiVersions: z.array(z.string()),
              accountId: z.literal(ACCOUNT_ID),
              collectionStartedAt: z.string(),
              collectedAt: z.string(),
              requests: z.number().int().min(1).max(2),
              period: z.enum(["requested_range", "current_at_collection"]),
            })
            .strict(),
        })
        .strict(),
    })
    .strict(),
]);
@Group({
  name: "credentials.meta-ads-xone",
  description: "Bounded X-One advertising reads through the credential broker",
  scope: "open",
})
export class MetaAdsXoneCommands {
  constructor(private readonly executeRead = runAdsRead) {}
  @Command({
    name: "read",
    remoteTimeoutMs: 60000,
    description: "Read the fixed X-One ad account without returning credentials",
    helpAfter: `
USE: ads-xone app delegates one bounded GET workflow for act_648200324708229.
DO NOT USE: Other accounts, arbitrary URLs, provisioning, publishing or budget/status changes.
INPUT: health, account, campaigns, adsets, ads, insights. Lists: limit 1-50 (25), after returned cursor.
Insights: since/until YYYY-MM-DD inclusive, 1-31 days within past90, level account|campaign|adset|ad.
EXAMPLES:
  ravi credentials meta-ads-xone read --params-json '{"operation":"account"}' --dry-run --json
  ravi credentials meta-ads-xone read --params-json '{"operation":"campaigns","limit":3}' --json
OUTPUT: planned/executed, dryRun, secretResolved, result.data/provenance. Exit0 success,1 failure,2 usage.
SAFETY: two GET maximum, 28s HTTP budget, no retry/redirect. Fixed meta-ads:xone connection, ads_read.
Requires read:meta.ads-xone:read, use:credential:meta-ads:xone, execute:meta-ads:read.
Dry-run checks context/metadata only. Credential lifecycle commands remain terminal-only.
ON ERROR: AUTH_* operator checks managed connection; never paste tokens in chat.
PROVIDER_CURSOR_INVALID restart without after. RATE_OR_SERVICE_LIMIT reduce range, wait before retry.
SOURCE: Meta Marketing API v25.0; ads-xone docs/SPEC.md, consulted 2026-12-01.
`,
  })
  @CommandAccess({ kind: "read", resource: "meta.ads-xone", action: "read", risk: "medium" })
  @Returns(adsReadReturnSchema)
  async read(
    @Option({ flags: "--params-json <json>", description: "Validated GET workflow for the fixed X-One account" })
    paramsJson?: string,
    @Option({
      flags: "--dry-run",
      description: "Validate metadata and permissions without resolving a secret or network",
    })
    dryRun?: boolean,
    @Option({ flags: "--json", description: "Print stable JSON response" }) asJson?: boolean,
  ) {
    const result = await this.executeRead(paramsJson, dryRun === true);
    if (asJson) console.log(JSON.stringify(result, null, 2));
    else console.log(`${result.status}: X-One advertising read`);
    return result;
  }
}
