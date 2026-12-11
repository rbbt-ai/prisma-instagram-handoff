import "reflect-metadata";
import { z } from "zod";
import { Command, CommandAccess, Group, Option, Returns } from "../decorators.js";
import { jsonObjectSchema } from "../return-schemas.js";
import { executeCampaign } from "../../credentials/providers/instagram-prisma/campaign-runtime.js";
import { ContractError } from "../agent-contract.js";
const schema = z
  .object({ status: z.enum(["planned", "executed"]), account: z.literal("prisma.rbbt"), result: jsonObjectSchema })
  .strict();
const helpAfter = `
USE: Fixed approved Prisma introduction campaign; consumer is the instagram-prisma App.
DO NOT USE: Arbitrary posts, comments, accounts, messages, credentials or URLs for Graph.
RULES: publish/run are dry-run by default. Only --execute permits network/writes. Unknown writes stop without retry.
EXAMPLES:
  ravi credentials instagram-prisma-campaign status --json
  ravi credentials instagram-prisma-campaign run --json
OUTPUT: {status,account,result}. Exit 0 success, 1 execution, 2 usage, 3 dry-run/policy.
RECOVERY: CAMPAIGN_SCOPES_REQUIRED: operator reviews managed connection; RECONCILIATION_REQUIRED: reconcile provider effects before any retry.
SOURCES: Meta Instagram Platform content-publishing, comment-moderation, private-replies; reviewed 2026-12-10.
`;
@Group({
  name: "credentials.instagram-prisma-campaign",
  description: "Bounded Prisma campaign through native credentials and durable state",
  scope: "open",
})
export class InstagramPrismaCampaignCommands {
  constructor(private call = executeCampaign) {}
  private output(result: Awaited<ReturnType<typeof executeCampaign>>, json?: boolean) {
    if (result.status === "planned")
      throw new ContractError(
        "credentials instagram-prisma-campaign",
        "WRITE_REQUIRES_EXECUTE",
        "Dry-run: use --execute only for an authorized campaign.",
        3,
        { plan: result },
      );
    if (json) console.log(JSON.stringify(result));
    return result;
  }
  @Command({ name: "status", description: "Inspect local campaign status without credentials or network", helpAfter })
  @CommandAccess({ kind: "read", resource: "instagram.prisma", action: "campaign.status", risk: "low" })
  @Returns(schema)
  async status(@Option({ flags: "--json", description: "Print JSON" }) json?: boolean) {
    return this.output(await this.call({ action: "status" }), json);
  }
  @Command({ name: "pause", description: "Pause future sends for the campaign", helpAfter })
  @CommandAccess({ kind: "mutate", resource: "instagram.prisma", action: "campaign.pause", risk: "low" })
  @Returns(schema)
  async pause(@Option({ flags: "--json", description: "Print JSON" }) json?: boolean) {
    return this.output(await this.call({ action: "pause" }), json);
  }
  @Command({
    name: "resume",
    description: "Resume the reconciled published campaign locally; default dry-run",
    helpAfter,
  })
  @CommandAccess({
    kind: "mutate",
    resource: "instagram.prisma",
    action: "campaign.resume",
    risk: "high",
    requiresConfirmation: true,
  })
  @Returns(schema)
  async resume(
    @Option({ flags: "--media-id <id>", description: "Expected authorized published media ID" }) mediaId?: string,
    @Option({ flags: "--execute", description: "Enable future processing; default dry-run" }) execute?: boolean,
    @Option({ flags: "--json", description: "Print JSON" }) json?: boolean,
  ) {
    return this.output(await this.call({ action: "resume", mediaId }, execute === true), json);
  }
  @Command({
    name: "publish",
    description: "Publish the single approved Prisma image; dry-run until --execute",
    remoteTimeoutMs: 60000,
    helpAfter,
  })
  @CommandAccess({
    kind: "mutate",
    resource: "instagram.prisma",
    action: "campaign.publish",
    risk: "high",
    requiresConfirmation: true,
  })
  @Returns(schema)
  async publish(
    @Option({ flags: "--image-url <url>", description: "Public HTTPS JPEG URL of approved art" }) imageUrl?: string,
    @Option({ flags: "--execute", description: "Execute authorized publication; default dry-run" }) execute?: boolean,
    @Option({ flags: "--json", description: "Print JSON" }) json?: boolean,
  ) {
    return this.output(await this.call({ action: "publish", imageUrl }, execute === true), json);
  }
  @Command({
    name: "run",
    description: "Process one bounded page of campaign comments; dry-run until --execute",
    remoteTimeoutMs: 60000,
    helpAfter,
  })
  @CommandAccess({
    kind: "mutate",
    resource: "instagram.prisma",
    action: "campaign.run",
    risk: "high",
    requiresConfirmation: true,
  })
  @Returns(schema)
  async run(
    @Option({ flags: "--execute", description: "Execute authorized sends; default dry-run" }) execute?: boolean,
    @Option({ flags: "--json", description: "Print JSON" }) json?: boolean,
  ) {
    return this.output(await this.call({ action: "run" }, execute === true), json);
  }
  @Command({
    name: "recover-reply",
    description: "Recover one public reply using an operator DM-delivery receipt; never sends DM",
    remoteTimeoutMs: 60000,
    helpAfter,
  })
  @CommandAccess({
    kind: "mutate",
    resource: "instagram.prisma",
    action: "campaign.recover-reply",
    risk: "high",
    requiresConfirmation: true,
  })
  @Returns(schema)
  async recoverReply(
    @Option({ flags: "--comment-id <id>", description: "Comment in the paused campaign" }) commentId?: string,
    @Option({ flags: "--receipt-hash <sha256>", description: "Hash of operator DM delivery evidence" })
    receiptSha256?: string,
    @Option({ flags: "--dm-delivered", description: "Attest operator confirmed actual DM delivery" })
    dmDelivered?: boolean,
    @Option({ flags: "--execute", description: "Execute authorized reply; default dry-run" }) execute?: boolean,
    @Option({ flags: "--json", description: "Print JSON" }) json?: boolean,
  ) {
    return this.output(
      await this.call({ action: "recover-reply", commentId, receiptSha256, dmDelivered }, execute === true),
      json,
    );
  }
}
