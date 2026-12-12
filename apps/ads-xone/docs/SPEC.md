# X-One Ads — candidato 0.1.0

Autorizado por Thiago em 01/12/2026 às 17h34 para integrar anúncios em leitura.
Conta fixa `act_648200324708229`, identificada na configuração do projeto legado.
Isso não muda o piloto orgânico @thiago_freire. Não executa escritas na Meta.

## Contrato-fonte (consulta 01/12/2026)

- https://developers.facebook.com/docs/graph-api/changelog/versions/ — Marketing
  v22 expirou em 19/02/2026; v25 aparece com expiração TBD. Fixamos **v25.0**
  para a integração nova, conforme exemplos da referência Insights. Sem fallback
  de versão. Proveniência registra versão solicitada e header efetivo quando presente.
- https://developers.facebook.com/docs/marketing-api/reference/ad-account/ —
  identidade, moeda e timezone; edges campaigns, adsets e ads.
- https://developers.facebook.com/documentation/ads-commerce/marketing-api/reference/ad-account/insights
  — GET, level account/campaign/adset/ad e time_range explícito.
- https://developers.facebook.com/docs/marketing-api/insights/ — requer ads_read;
  acesso à conta também é necessário. Não comprovar permissões por variável local.
- https://developers.facebook.com/docs/marketing-api/insights/best-practices/ —
  consultas síncronas podem exceder capacidade; sem retry automático, reduzir janela.
- https://developers.facebook.com/docs/graph-api/results/ — usar ausência de next
  como fim, inclusive páginas vazias. Nunca seguir URL retornada pela Meta.

## Operações e limites

`health` local valida contexto/permissões/conexão/adaptador sem resolver segredo.
`health --remote` e `account` consultam identidade, moeda, timezone e status.
`campaigns`, `adsets`, `ads`: uma página de 1–50 objetos (padrão 25), campos
estritamente selecionados. Todas as consultas saem do endpoint da conta fixa;
nenhum ID externo é aceito. Cada linha deve ter account_id correspondente.
`insights`: resultados por nível account/campaign/adset/ad, período inclusivo
since/until (1–31 dias; até 90 dias anteriores à data UTC atual). Sem breakdowns,
relatórios assíncronos, filtros arbitrários, agregação de páginas ou soma de alcance.
Moeda e timezone vêm da conta; datas interpretadas pela Meta no timezone da conta.
Valores monetários/contadores decimais permanecem strings; ausente permanece null.
Conversões por actions e action_values preservam action_type; não são somadas.
Atribuição: padrão do provider, sem afirmar janela ou equivalência com Ads Manager.

Até dois GET por operação (identidade + edge), 12s por GET, 28s total HTTP,
2MB por resposta. Cursor opaco vinculado à consulta por hash; limite e intervalo
devem permanecer iguais. Resposta acima do limite falha, sem truncamento silencioso.
Sem retries, redirects, cache ou coleta automática. Erros Graph code190→AUTH_EXPIRED,
10/200/403→PROVIDER_PERMISSION_DENIED,429/4/17/32/613/5xx→RATE_OR_SERVICE_LIMIT;
nenhum corpo/URL de erro bruto sai do broker.

## Fronteiras

App separado `ads-xone`, contexto-filho, CLI público e broker nativo dedicado
`credentials meta-ads-xone read`. Conexão lógica `meta-ads:xone`, escopo ads_read.
Capacidades: use:credential:meta-ads:xone, execute:meta-ads:read e
read:meta.ads-xone:read. Metadados/contexto/política antes de segredo e rede.
O broker recebe token somente internamente e envia Authorization header; nunca
querystring, argv ou JSON público. Keychain reader fixo, mesmo /usr/bin/security,
15s; sem alterar ACL. Credencial ausente/desativada/escopo incorreto falha antes
da rede. Runtime não possui expiresAt no registro; code190 sinaliza renovação.

Storage/eventos/UI/artifacts: N/A nesta entrega, CLI stateless. Auditoria nativa
registra operação, ator/contexto, resultado e código sanitizado. Evidências locais
de QA são sintéticas. Nenhuma sincronização do legado nem leitura de seu SQLite.
Conexão, instalação e evidência real continuam gates separados da implementação.

## Aceitação

Fixtures: cada operação, paginação vazia/final/limite/mismatch, métrica null,
decimais sem perda, conta/linhas erradas, expiração/rate limit/redirect/payload
excessivo, permissão/conexão negada antes de segredo e rede, dry-run sem segredo,
CLI JSON/erros, alias com contexto-filho permitido e negado. Regressão orgânica.
Real após provisionamento/ativação: health remoto 1 GET, account, três listas
limit3 e insights account em período fechado. Parar no primeiro erro/prompt.
