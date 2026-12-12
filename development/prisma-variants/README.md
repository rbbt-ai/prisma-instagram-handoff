# Instagram Prisma

Preparação local 0.1.0: três leituras de @prisma.rbbt (health, profile e feed), com broker dedicado e identidade fixa. Não instalado, não autenticado e ainda sem prova real na Meta.

CLI: `bun cli.ts --help`; testes: `bun test`; tipos: `bun run typecheck`.

O processo do app importa apenas CLI, contrato e porta Ravi. O adaptador HTTP e o executor autenticado pertencem à fonte do broker e não devem ser empacotados no app instalado. Veja docs/SPEC.md e docs/PROVISIONING.md.

Candidate 0.2.0 adds the approved Prisma campaign; see [campaign contract](docs/CAMPAIGN.md).
Publication and comment-to-DM operations are separate from the existing reads and require
native broker support, explicit write capabilities and reviewed connection scopes.

Recovery candidate 0.3.0 adds `campaign recover-reply --comment-id ID --receipt-sha256 SHA256 --dm-delivered` (dry-run; add `--execute` for the authorized reply). It preserves the operator attestation separately from Meta IDs, sends no DM, and leaves campaign/cron paused. See docs/CAMPAIGN.md (README) or CAMPAIGN.md (SPEC). This release keeps the current fixed messages; previously approved text variants remain a separate uninstalled candidate.
