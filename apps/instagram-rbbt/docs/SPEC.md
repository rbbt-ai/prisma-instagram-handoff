# Instagram Rbbt — contrato de leitura 0.1.0

Resultado: consultar @rbbtlab como conta adicional, preservando os apps Thiago e X-One. Thiago autorizou Instagram e anúncios em 02/12/2026 e adiou anúncios às15h52 por falta do ID. Stories permanece adiado.

Sete operações: health (local por padrão; --remote identifica na Meta), profile, feed, post.last, post.comments, post.insights e overview. CLI real bun cli.ts; alias ravi instagram-rbbt. Cada operação usa result.v1, exit0/1/2/3 e erros sanitizados. Métodos GET, host fixo graph.facebook.com, sem URL/conta/versão/credencial escolhida pelo caller. Conta IG17841456506450612/@rbbtlab, página676784462179945. Identificação histórica de13/10; validade atual não comprovada.

Fronteira: broker nativo credentials instagram-rbbt read; contexto-filho emitido pelo App Router; requer read:instagram.rbbt:read, use:credential:instagram:rbbt e execute:instagram:read. Conexão gerenciada própria com escopo interno read. Cadastro continua restrito ao Terminal do operador. Token bruto permanece no broker; o adaptador interno recebe sua associação aos IDs fixos. A identidade da Meta é conferida a cada execução e propriedade de mídia antes de comentários/métricas. Credencial de Thiago não é fallback. Health local consulta apenas metadados; falha antes de rede quando falta autorização/conexão. Dry-run nativo não resolve segredo.

Limites: feed12 por padrão, comentários25, ambos1–50 por página e nextCursor/nextCommand; última publicação1; overview perfil+6posts. Até20GET/40s por operação,12s por requisição, corpoJSON até2MB. Retry uma vez apenas em rate-limit/5xx. Leitor Keychain existente limitado a15s, sem alteração de ACL. No máximo7 métricas por mídia; ausente=null, zero preservado, código100 de métrica vira indisponível, autenticação/permissão falham. Insights são lifetime; não somar alcance. Páginas incompletas não representam toda a conta. Não grava banco/cache/mídia; storage/events/artifacts/UI N/A para este incremento; auditoria nativa registra apenas status e códigos.

Fonte reaproveitada: runtime-deployment/compatible-20261029/app, sete leituras revisadas; broker-policy atual e leitor compartilhado preservados. Modificações: identidade/conexão/namespaces, leitor dedicado ao item Rbbt, limite de resposta2MB, verificação explícita de capability nativa. Apps de origem e candidatos anteriores imutáveis.

Referências oficiais consultadas02/12/2026:
- https://developers.facebook.com/docs/graph-api/changelog/versions/ — Graphv22.0 até20/05/2027; Marketingv22.0 já expirou e não é usado neste app.
- https://developers.facebook.com/documentation/instagram-platform/instagram-api-with-facebook-login — contas profissionais, mídia, comentários, insights, paginação por cursor.
- https://developers.facebook.com/documentation/instagram-platform/insights

Autorização externa da Meta deve ser comprovada por consulta real; o escopo interno read não concede permissões na Meta. Nenhuma publicação, DM, moderação ou gasto implementado. Skill/indexação, cadastro, instalação+restart combinado e prova real são gates pendentes até evidência.
