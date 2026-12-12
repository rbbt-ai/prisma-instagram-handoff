# Expansão autorizada em 29/10/2026

Thiago pediu adicionar as demais funcionalidades do MCP às 18h27. O plano de
sete etapas segue como mapa de implementação. A autorização cobre construção
e testes simulados. Cada publicação, mensagem, moderação destrutiva ou alteração
de orçamento real exige alvo, conteúdo e limites definidos pelo operador.

## Primeiro bloco: análise e histórico

O operador precisa localizar conteúdo próprio e comparar contadores observados
sem inferir dados ausentes ou histórico anterior à coleta. O CLI de domínio
continua Bun/Commander e usa o broker público já instalado. Nenhum endpoint
Meta, leitor de credencial ou escopo remoto foi ampliado neste bloco.

| Operação | Fonte | Efeito | Limite/prova |
| --- | --- | --- | --- |
| media.search | feed do broker, filtro literal de legenda/hashtag | leitura | Uma página, 1–50; Unicode e hashtag inteira testados |
| analytics.top | contadores likes/comments do feed | leitura | Ranking somente da amostra; null fica no fim |
| analytics.formats | contadores do feed por formato | leitura | Média/soma dos valores conhecidos; amostra pequena explícita |
| history.capture | profile e feed do broker | gravação local | Chave idempotente; sem snapshot parcial em falha |
| history.list | SQLite própria | leitura local | 1–50 e offset; total e próximo comando |
| history.compare | dois snapshots existentes | leitura local | Ordem temporal, mesma conta/tipo e interseção de posts |

O contrato-fonte é o CLI público validado do app 0.2.0 e os envelopes
`src/ravi-port.ts`, `src/contract.ts` e `schemas/result.v1.json`. A API permanece
GET no broker, com os mesmos limites e tratamento de falhas. A tentativa de
ler a documentação online da Meta em 29/10 retornou indisponibilidade/429;
nenhum endpoint novo foi implementado a partir de fontes secundárias.

## Armazenamento e permissões

SQLite `state/history.db`, relativa à raiz do app, tabela `snapshots`, propriedade
exclusiva deste app. Criação idempotente do schema v1; retenção durável. Backup
e atualizações preservam `state/`. Captura exige `mutate:instagram-thiago-v2:history`
no router e no contexto do CLI; não equivale a escrever no Instagram.
O App Router exige `--execute` para a captura local; sem a flag devolve
`WRITE_REQUIRES_EXECUTE`/exit 3 antes de iniciar o CLI. Isso não amplia a
autorização nem exige nova confirmação humana para testes já autorizados.

Snapshots guardam IDs, formato, data da publicação, contadores numéricos e
procedência. Não guardam legenda, texto de comentários, autores, tokens ou
chaves de contexto. O histórico nunca transforma ausente em zero, nem a saída
de um post da amostra em exclusão. Seguidores líquidos não distinguem ganhos e
perdas. Captura com a mesma chave e entrada reaproveita a coleta; com entrada
diferente falha. A coleta não é atômica na Meta; fontes incluem seus horários.

Storage: sim, para comparações observadas e recuperação idempotente.
Events: não, ainda não há consumidor dependente de eventos.
Artifacts: não há exportação/registro no ledger nesta entrega.
UI: não, as operações são consumidas pelo CLI/agent.
Rotina: não ativada; cadência e retenção operacional ainda precisam definição.

## Próximos blocos ainda não implementados

Métricas de conta/audiência e Stories; anúncios em leitura após identificar o
ativo autorizado; conversas e envio controlado; preparação/publicação de
conteúdo e agendamento; alterações de campanhas com limites; painel e piloto.
Ferramentas incompatíveis da V1 continuam bloqueadas ou descartadas conforme
o inventário, sem promessa de portar todas literalmente.

## Aceitação

Testes com dados simulados verificam busca, paginação, ranking, ausências,
comparações, privacidade, idempotência e falhas de autorização/provedor.
Validação real continua pendente: após ativação da 0.2.0, health local passou,
mas health remoto falhou e o comando público do broker devolveu
`AUTH_UNAVAILABLE`, antes da Meta. A permissão local do leitor foi salva, porém
a leitura efetiva da credencial ainda não foi comprovada.
