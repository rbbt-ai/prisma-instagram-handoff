---
name: instagram-prisma
description: Consulta @prisma.rbbt e opera sua campanha aprovada pelo broker nativo, com recuperação auditável.
---

# Instagram Prisma

Use para consultas da conta @prisma.rbbt, ID 17841420137586049, após cadastro e ativação. Esse ID foi informado pelo operador; a primeira consulta real precisa validá-lo.

Inspecione `ravi apps show instagram-prisma --json` e `ravi apps check instagram-prisma --json`. O CLI real implementa `health`, `profile` e `feed`; use `ravi instagram-prisma <op> --help` para argumentos.

- `ravi instagram-prisma health --json`: metadata local; não comprova acesso à Meta.
- `ravi instagram-prisma health --remote --json`: verifica ID e username pela Meta.
- `ravi instagram-prisma profile --json`: perfil e contadores atuais.
- `ravi instagram-prisma feed --limit 3 --json`: uma página de até três publicações, com nextCursor/nextCommand quando aplicável.

O resultado distingue dados e procedência. Números ausentes são null. Feed vazio é um resultado válido, não uma falha de autenticação. Nunca some snapshots como histórico.

Falha AUTH_* exige revisar a conexão nativa com o operador; cadastro é restrito ao Terminal local. ACCOUNT_MISMATCH interrompe a leitura. Não tente outra conta ou token como fallback. Na aceitação acompanhada, parar no primeiro erro ou prompt repetido e reconciliar os marcadores antes de repetir.

As leituras e as operações de campanha abaixo têm permissões separadas. Anúncios e insights não estão nesta versão. Não resolve nem retorna credenciais ao processo do app. Manifesto e skill não concedem permissões. Instalação/reinício compartilhado precisam do combinado específico do projeto.

## Campaign candidate 0.2.0

New operations: `ravi instagram-prisma campaign status|publish|run|pause --help`.
See docs/CAMPAIGN.md. Only the fixed approved Prisma introduction is supported.
publish/run default to dry-run and need --execute for authorized external effects.
Never retry uncertain writes, clear locks, or alter scopes to bypass a denial.
The live connection was read-only at preparation; source is not proof of installation,
Meta permissions, published content or active monitoring. No automated schedule yet.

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

## Explicit local resume — 0.3.1 (2026-12-11)

`ravi instagram-prisma campaign resume --media-id 18110491907253839 --execute --json` enables the published campaign after reconciliation. Without execute the native CLI only plans. This operation checks context/capabilities and managed connection scopes; it never resolves a token or calls Meta. Publication identity must match the supplied media ID. Existing lock, campaign error, uncertain/inflight comment, unknown state or incomplete/inconsistent recovery receipt blocks resumption. It preserves comments, receipts, cursor and original content, and does not schedule jobs. Repeated resume is idempotent. Pause remains the inverse. Storage uses the existing campaign ledger; no new UI, events or datastore. Operational evidence is saved under evidence/prisma-resume-20261211.
