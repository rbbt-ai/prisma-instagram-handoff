# Instagram Prisma — preparação 0.1.0

Permitir que Thiago conecte e consulte @prisma.rbbt como conta adicional, mantendo os apps existentes.

Identidade informada pelo operador em 10/12/2026 às 16h52: `17841420137586049`, username `prisma.rbbt`. Ainda não validada pela Meta. O relato “feito” de 16h50 foi interpretado como inclusão no portfólio empresarial; não comprova autorização da API. Página vinculada e tipo de token permanecem pendentes.

## Contrato inicial

- `health`: metadata local por padrão; `--remote` verifica ID e username na Meta, um GET nominal.
- `profile`: perfil e contadores atuais, um GET nominal; números ausentes são null.
- `feed`: valida perfil e lê uma página de mídia própria, dois GET nominais; limite padrão três, máximo cinquenta, cursor devolvido pelo provider.

Somente GET, host graph.facebook.com e versão v22.0, como no adaptador Rbbt existente. Recursos fixos: conta e sua coleção /media. Sem conta, host, conexão, URL ou credencial escolhidos pelo caller. Até quatro tentativas HTTP/40 segundos por operação, prazo de doze segundos por requisição e corpo máximo de 2 MB; uma repetição somente em rate limit/5xx. Erros sanitizados com exit 1/2/3; saída JSON result.v1. Leituras são idempotentes; nenhum retry externo automático de testes reais.

O CLI público chama o broker nativo dedicado `credentials instagram-prisma read` em contexto-filho. Credenciais e resolução permanecem no broker; ausência, desativação, escopo e permissões são conferidos antes da rede. Conexão separada `instagram:prisma`, sem fallback para Rbbt/Thiago. A autorização real pode usar o fluxo Meta aplicável ao ativo, a confirmar. O client verifica o ID e o username efetivamente retornados antes de ler mídia. Nenhum ID de Página é inventado nem usado como prova artificial da autorização.

Capacidades do filho: whoami/check, leitura de metadata, read:instagram.prisma:read, use:credential:instagram:prisma e execute:instagram:read. Manifesto não concede capabilities. Leitor Keychain existente, ACL e identidade de execução preservados.

Storage, eventos, artifacts e UI: não nesta conexão inicial, que devolve snapshots com procedência; a auditoria é a nativa. Skill operacional e schemas acompanham o app. Fonte reaproveitada: rbbt-app, com redução para três leituras e identidade própria; o app anterior não é editado.

## Fontes oficiais consultadas em 10/12/2026

- https://developers.facebook.com/documentation/instagram-platform/overview
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login/get-started
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-instagram-login
- https://developers.facebook.com/docs/graph-api/changelog/versions/

Facebook Login usa conta profissional ligada a uma Página. Instagram Login e Unified Login possuem outros requisitos; não declarar uma Página obrigatória para toda integração nem reutilizar tokens entre fluxos por suposição. A versão/capacidade do token escolhido precisa ser conciliada antes da ativação.

## Aceitação real pendente

Cadastro local da conexão e ativação combinada precedem qualquer leitura real. Uma health remota com observação do operador; se passar sem prompt repetido, perfil e feed de até três itens (quatro GET nominais no total). Parar no primeiro erro, identidade divergente ou prompt repetido; nenhuma repetição automática. A autorização para conectar não autoriza publicação, mensagens ou gasto.

Este documento não comprova implementação, instalação, autenticação ou homologação.

## Candidate campaign extension 0.2.0
The fixed approved publication/comment-to-DM workflow is specified in CAMPAIGN.md.
Four additional operations (campaign.status/publish/run/pause) use a separate native
broker group, domain SQLite and explicit capabilities. Existing GET contracts remain.

Recovery candidate 0.3.0 adds `campaign recover-reply --comment-id ID --receipt-sha256 SHA256 --dm-delivered` (dry-run; add `--execute` for the authorized reply). It preserves the operator attestation separately from Meta IDs, sends no DM, and leaves campaign/cron paused. See docs/CAMPAIGN.md (README) or CAMPAIGN.md (SPEC). This release keeps the current fixed messages; previously approved text variants remain a separate uninstalled candidate.

## Explicit local resume — 0.3.1 (2026-12-11)

`ravi instagram-prisma campaign resume --media-id 18110491907253839 --execute --json` enables the published campaign after reconciliation. Without execute the native CLI only plans. This operation checks context/capabilities and managed connection scopes; it never resolves a token or calls Meta. Publication identity must match the supplied media ID. Existing lock, campaign error, uncertain/inflight comment, unknown state or incomplete/inconsistent recovery receipt blocks resumption. It preserves comments, receipts, cursor and original content, and does not schedule jobs. Repeated resume is idempotent. Pause remains the inverse. Storage uses the existing campaign ledger; no new UI, events or datastore. Operational evidence is saved under evidence/prisma-resume-20261211.
