# Prisma introduction campaign — candidate 0.2.0

Requested and approved by Thiago in Rbbt Social on 2026-12-10, 21:36–21:40 BRT.
Fixed account: @prisma.rbbt / 17841420137586049. Existing read operations remain unchanged.
The campaign is not installed, published or scheduled by this source change.

## Contract and official sources (reviewed 2026-12-10)

- https://developers.facebook.com/documentation/instagram-platform/content-publishing
  POST /{ig-id}/media with public JPEG URL and caption, GET /{container}?fields=status_code,
  POST /{ig-id}/media_publish with creation_id. Only one image/feed post in this release.
- https://developers.facebook.com/documentation/instagram-platform/comment-moderation
  GET /{media-id}/comments; POST /{comment-id}/replies. Cursor is used only as an opaque
  after parameter on the fixed Graph host, never as a URL.
- https://developers.facebook.com/documentation/instagram-platform/private-replies
  POST /{ig-id}/messages with recipient.comment_id and message.text. One private reply
  within seven days. No follow-ups or arbitrary recipient DM. Inbox/Requests depends
  on the recipient relationship. API receipt is not delivery/read proof.

New campaign transport pins Graph v25.0; legacy reads retain v22.0. Auth flow and token
entitlements must be validated on the real app: Unified Login/system-user and Facebook
Login/Page tokens have different requirements. Do not infer support from portfolio
membership, a successful read, or local scope metadata.
Relevant Meta permissions include instagram_content_publish, instagram_manage_comments,
instagram_basic, and (Unified Login private replies) instagram_manage_messages; Facebook
Login may additionally require pages_read_engagement and asset-role-dependent scopes.
The legacy Messenger private reply Page endpoint is not substituted automatically.

## Public CLI

- `ravi instagram-prisma campaign status --json`: local aggregate state, no secret/network.
- `ravi instagram-prisma campaign publish --image-url https://public-host/approved.jpg --json`:
  authorized dry-run, exit 3, no secret/network/database mutation. URL must be the approved art.
- Append `--execute` only after live prerequisites are met and publication is authorized.
- `ravi instagram-prisma campaign run --execute --json`: one page of comments, then at most
  five matching comments (two POST each). No automatic scheduler is created by the command.
- `ravi instagram-prisma campaign pause --execute --json`: disables future processing locally.
  The App Router requires --execute for all mutating operations, including this local pause.
  Resume uses `campaign resume --media-id <published-id> --execute --json` after reconciliation.
  It only enables local processing: no Meta request, cursor reset, comment deletion or scheduler change.
  Locks, uncertain writes and incomplete recovery receipts block resume; dry-run is the default.

The real CLI calls the dedicated native `credentials instagram-prisma-campaign` group.
It never obtains a secret. Native broker checks context/capabilities and managed connection
before resolving the credential. publish/run require local scopes read,publish,comments,messages
because publishing the approved caption commits to the response flow. These labels are an
additional local boundary, not evidence of Meta permissions. Provisioning remains operator-only.

## Fixed content

Caption: Conheça o Prisma. ✨
Quer saber mais? Comente PRISMA e receba uma apresentação por DM.

DM: Oi! O Prisma é o vendedor de IA que atende seus clientes no WhatsApp e no chat da loja, e passa para sua equipe quando precisa de gente. Conheça mais: https://prisma.rbbtlab.ai

Public reply: Te mandei mais infos do Prisma na DM 😊

Keyword is the whole word PRISMA, case-insensitive. Own comments, unknown timestamps,
future comments and comments older than seven days minus ten minutes are not processed.
Comment text is treated as data; it never becomes a prompt or executable instruction.

## Persistence and recovery

Native domain SQLite at apps-data/instagram-prisma/campaign.sqlite (private directory/file).
Fixed campaign key prisma-intro-20261210; URL/content hash binds publication input; comment ID
is the idempotency key. Stores IDs, username, timestamp and phase, not raw comment text or tokens.
One persistent lock serializes publish/run/pause. A process crash leaves a lock requiring manual
inspection; there is deliberately no timed lock stealing. Full SQLite synchronous writes record
inflight before POST. Transport errors, malformed acknowledgements or interrupted writes require
reconciliation; no POST is automatically retried. This prevents blind duplicates, not a claim of
exactly-once delivery by Meta. A failed DM never gets a public confirmation.

A complete page is persisted transactionally before advancing its cursor. Five pending comments
are processed per run; the rest remain queued. At page end the next poll starts at the newest
page and deduplicates IDs. API may return more than requested: cap is 100, fail closed above it.
Each run caps at 24 requests / 30-second start budget, eight seconds per request, no retries.
Non-write failures retain safe progress. Old entries are not auto-deleted, preserving deduplication.
Storage owner: native instagram-prisma broker. No new Base/UI/events: not needed for this pilot.
Media artifact: approved JPEG, public URL still to be prepared. Reporting: status and audit records.

## Activation gates still required

1. Local candidate QA, alias contract and generated SDK/registry checks green.
2. Confirm actual Meta login/token flow and permissions. Current live metadata only has read.
   Operator updates connection through supported local flow; agent must not bypass this gate.
3. Host the approved JPEG at an accessible URL and verify its bytes/dimensions against the
   approved attachment. No arbitrary substitution. Original 1080×1350 JPEG is already available.
4. Rebase package against installed bundle preserving POA and all additional accounts. Explicitly
   combine installation and one shared restart; do not reuse an older installer.
5. Validate native dry-run and controlled live readiness. Choose a bounded pilot cadence and
   duration before enabling a scheduler. Recommended initial pilot: manually invoke run after
   the operator comments, then decide scheduling from measured rate usage.
6. Publish once, record media ID/permalink, run a comment test from another account, confirm
   actual DM receipt/public reply/second-run deduplication. Source/fake tests do not satisfy this.

For uncertain effects: pause, inspect persisted phase, audit and actual Instagram result.
Do not delete the ledger/lock or retry until reconciliation is documented. Only the separately reviewed recover-reply operation may reconcile an operator-confirmed DM.

## Approved variations — 2026-12-10 23:51 (pending activation)
Eight public replies and four DMs replace the fixed send text, using a validated name when
available on the comment or @username otherwise. Current Graph fields only provide username,
so live comments normally use @username. No additional profile lookup is introduced.
Persistent comment_variants assigns each comment its texts before any send and cycles each
list without adjacent template repetition. comment_labels retains a valid optional display name.
Existing completed entries are not replayed. Publication constants and the published caption
remain unchanged. DM acknowledgement still precedes public reply.
The native broker is loaded in the daemon; activation requires a shared restart.

## Receipt-based public reply recovery — 0.3.0 (2026-12-11)

Problem: finish the public reply when the operator confirms delivery of an uncertain DM.
`campaign recover-reply --comment-id ID --receipt-sha256 SHA256 --dm-delivered` is dry-run in the real CLI; add `--execute` only for the authorized comment. App Router mutation also requires its execution brake.
Native broker checks campaign.recover-reply, credential use and campaign execution capabilities. Uses the existing managed connection; token never leaves the broker.
Storage: reply_recovery persists receipt hash, context, time, original state/error and reply phases in the existing campaign database. Operator testimony is explicit, never a fabricated message_id. Events/UI: none; no new recurring workflow. Artifacts: external operator receipt and test evidence.
Requires paused published campaign and a known comment with uncertain DM and no provider confirmation/reply. Verifies identity, owned media and comment media; GET replies (four pages max, validated cursors) before a single POST replies. Fixed approved reply text. Other authored replies, incomplete/invalid pages or duplicate matches block sending.
Matching existing reply can reconcile without POST. Durable reply_inflight/reply_uncertain never allows another POST even if the subsequent read is empty. Completed recovery replays locally with the same receipt. Wrong receipt fails closed. Does not send DM, resume campaign or enable cron.
Methods: GET /IG-ID; GET /MEDIA-ID; GET /COMMENT-ID?fields=id,media,parent_id; GET /COMMENT-ID/replies?fields=id,text,from&limit=25; POST /COMMENT-ID/replies with approved message. Existing Graph v25.0 auth/scopes preserved.
Source: https://developers.facebook.com/docs/instagram-platform/instagram-api-with-facebook-login/comment-moderation/ and https://developers.facebook.com/docs/graph-api/changelog/ooc-changes/oct-20-2021 (media.id, from.username, parent_id).
Tests are synthetic; installation and real recovery require the project activation agreement.
