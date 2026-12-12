# Rankings, formatos e visão consolidada — candidato 0.7.0

Thiago autorizou em 26/11 às 12h41 o bloco apresentado às 12h40. Objetivo:
comparar a amostra de conteúdo próprio e reunir os indicadores da conta sem
misturar populações, períodos ou fontes; preparar prova real reproduzível.

Fontes: contrato CLI atual de analytics.recent, account.insights,
audience.insights e docs/audience-20261124.md. Conferidas em 26/11/2026:
- https://developers.facebook.com/documentation/instagram-platform/reference/instagram-media/insights
- https://developers.facebook.com/documentation/instagram-platform/api-reference/instagram-user/insights
Referências atuais v27; runtime mantém v22. Nenhuma nova métrica ou endpoint
Meta neste bloco. Dados ausentes são null; alcance de posts não é aditivo como
pessoas únicas. Prova de elegibilidade e compatibilidade v22 permanece pendente.

## Operações (todas read)

- analytics top: sem datas preserva modo anterior (likes, comments,
  likes_comments, uma página até 50). Com --since e --until usa analytics.recent,
  uma página até 4 posts (default 3); acrescenta views, reach, total_interactions.
  Ordenação decrescente, ausentes ao fim, empate mantém ordem original. A janela
  é de publicação; insights são lifetime. Ranking não representa toda a conta.
- analytics formats: sem datas preserva contadores anteriores. Com intervalo
  completo agrupa a mesma amostra até 4 por IMAGE/CAROUSEL_ALBUM/REELS/VIDEO.
  Cada métrica registra soma/média dos conhecidos e denominadores/ausências.
  Alcance é soma de alcances dos posts, explicitamente não audiência única.
  Sem extrapolação, teste estatístico ou recomendação causal.
- analytics overview: operação nova com intervalo obrigatório; limite 1–4,
  cursor opcional e dimensão demográfica explícita (defaults followers/country/
  this_month). Três leituras de broker independentes em paralelo, no máximo 3;
  engagement da conta, demografia e analytics.recent. Nenhuma leitura duplicada
  para derivar ranking/formato. Cada fonte mantém seu período e timestamps;
  a coleta não é atômica. Até 30 GET normais, limite máximo de 60 com retries
  por três invocações de orçamento próprio 20 GET/40s. Subprocessos limitados
  pelo cliente Ravi; falha em qualquer leitura impede sucesso consolidado.
  Ausência de métrica/limiar demográfico pode gerar parcial explícito. Cursor
  avança apenas amostra de posts; repetir atualiza também conta/demografia.

Nenhum novo storage, evento, artifact de produto, UI, rotina ou grant. O relatório
é saída transitória JSON; roteiro de homologação grava somente metadados de
validação sanitizados. Sem publicação/mensagens/gasto, instalação ou restart.

## Homologação preparada

Roteiro separado tests/live-intelligence.ts cobre as nove operações 0.5/0.6,
os modos avançados de top/formats e analytics.overview. Usa exclusivamente alias,
contexto-filho e origem real, checkpoints e falha segura. Não grava conteúdo,
IDs de mídia, cursores, URLs, categorias demográficas, métricas ou segredo.
Vazio/indisponível pode comprovar transporte, mas não vira cobertura completa:
registrar pendência e não passar homologação. Não executado contra Meta neste bloco.

## Gates

Legado preservado, inputs incompletos antes do broker, ordenação estável/null,
zero, grupos/denominadores corretos, página vazia com cursor, fonte/período e
propriedade válidos, falha de qualquer componente, limite/concor­rência explícitos.
CLI/alias QA positivo e negativo, manifest/schema/help, suite app e SDK nativo
sem drift. Runtime nativo reutilizado por hash do candidato 0.6, sem rebuild ou
novo GET. Empacotar candidato separado, preservar patch POA e anteriores.
