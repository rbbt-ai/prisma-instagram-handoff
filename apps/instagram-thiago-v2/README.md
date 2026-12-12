# Candidato 0.7.1 — paginação de carrosséis

A versão ativa é 0.7.0/25 operações. Este candidato preserva os excedentes de
uma página de carrossel em continuações limitadas, com conferência da coleção.
Contrato em [carousel-pagination-20261130.md](docs/carousel-pagination-20261130.md).
Não instalado; ativação e teste real pendentes. Stories continua adiado.
Os registros abaixo são históricos e não substituem este estado atual.

# Instagram · Thiago V2

Base da fase 02 do Rbbt Social. Conta exclusiva: `@thiago_freire`.

O candidato anterior 0.4.0 acrescentou `stories list` e `stories insights` às 13 operações
anteriores. Consulte [o contrato de Stories](docs/stories-20261029.md). O pacote
precisa ser instalado junto à expansão do broker e ativado com reinício
coordenado do daemon. A versão instalada anterior é 0.3.0.

Em 29/10 às 19h33 uma consulta real de conexão passou pelo broker e pela Meta.
A autorização do Keychain não persistiu e a consulta seguinte falhou. Isso não
homologa as sete leituras pelo app nem os novos comandos de Stories.

## Operação

```sh
ravi instagram-thiago-v2 help
ravi instagram-thiago-v2 check --json
ravi instagram-thiago-v2 health --json
ravi instagram-thiago-v2 feed --limit 5 --json
ravi instagram-thiago-v2 stories list --limit 25 --json
ravi instagram-thiago-v2 stories insights 18000000000000001 --json
```

As sete operações básicas são `health`, `profile`, `feed`, `post last`, `post comments`, `post insights` e `overview`. Cada uma tem `--help` com exemplos, formato e erros. `health` sem `--remote` não consulta a Meta. O CLI retorna erro e status não-zero para conexão ausente, autorização negada ou integração indisponível.

## Fronteira do broker

`cli.ts` → `src/ravi-port.ts` → CLI público Ravi. Esse caminho não importa o cliente Meta, não recebe segredo e não lê backend de credenciais.

`src/broker-action.ts` é a implementação vinculada ao broker nativo: resolve contexto, exige uso da conexão e ação de leitura, confere metadata ativa/escopo e exige uma decisão da política nativa para a invocação exata. Se houver aprovação obrigatória, ela precisa estar satisfeita no runtime antes de resolver o segredo e executar `src/meta-read.ts`. `planInstagramRead` preserva as verificações e não resolve segredo nem chama HTTP. Os ports são internos e não devem virar um endpoint de parâmetros arbitrários.

O adaptador restringe host, versão, método, conta, página, recursos, orçamento de chamadas e tentativas. Publicações são verificadas antes de comentários ou insights. Métricas ausentes retornam `null` com motivo; carrosséis consultam o álbum. Listas cobrem apenas uma página.

Para detalhes da integração e da reconciliação, consultar [broker-integration.md](docs/broker-integration.md). Não usar importação privada do runtime ou leitura direta do Keychain/Vault como alternativa à integração.

## Desenvolvimento

```sh
bun install --frozen-lockfile
bun run typecheck
bun test
```

Os testes usam credenciais fictícias e HTTP injetado. `tests/router-entry.ts` serve exclusivamente ao pacote temporário de QA pelo App Router, com `provenance.synthetic=true`; não aparece nas operações do manifesto de produção. Resultados simulados não são métricas da conta.

Para uma nova validação de leitura, executar no workspace do produto com um caminho de relatório novo:

```sh
bun app/tests/live-validation.ts evidence/phase-02-20261029/live-validation-nova-rodada.json
```

Esse roteiro usa somente o alias instalado: health local/remoto, perfil, feed, última publicação, comentários, overview e insights dos formatos disponíveis. Interrompe em falhas e não armazena conteúdo sensível. O limite externo é 120 segundos; subprocesso interno 65 segundos; adaptador Meta 40 segundos e 20 chamadas. Os testes locais usam respostas sintéticas. O roteiro real posterior à aprovação interativa passou no health local e parou no remoto, exigindo nova autorização do Keychain.

A expansão adiciona `media search`, `analytics top`, `analytics formats`, `history capture`, `history list` e `history compare`. Snapshots guardam somente contadores, IDs e procedência em SQLite própria; não guardam legendas ou conteúdo de comentários. Captura exige chave idempotente e permissão de histórico. Não há coleta automática. Métricas de conta, seguidores, detalhes e filhos foram desenvolvidas na 0.5.0, ainda sem instalação ou homologação. Publicação, Direct, moderação e anúncios permanecem pendentes.

O pacote fonte fica no workspace do produto. A instalação em `~/.ravi/apps/instagram-thiago-v2` contém uma cópia versionada; alterações devem ser testadas e reinstaladas. O app Camys permanece separado.

Stories: imagens e vídeos disponíveis na API, lista paginada e oito métricas.
`navigation` é total, sem decomposição. Não há arquivo de Stories, publicação,
leitura de espectadores individuais, download ou coleta automática.

## Homologação da inteligência (0.5–0.7)

Após autenticação persistente e ativação combinada, o roteiro abaixo cobre os
casos configurados das nove operações 0.5/0.6 e de top/formats/analytics.overview:

```sh
bun app/tests/live-intelligence.ts evidence/novo-relatorio-intelligence.json 2026-11-01 2026-11-08
```

Use intervalo UTC válido e arquivo novo. O roteiro chama somente o alias,
registra checkpoints sanitizados, recusa origem sintética/antiga e não grava
posts, métricas, categorias demográficas, IDs, cursores, links ou segredos.
Página vazia, demografia indisponível e falta de carrossel/métricas deixam
pendências; não viram homologação completa. Cobre casos configurados, não todas
as dimensões/formatos possíveis. Testado com fixtures, não executado na Meta.
Roteiros anteriores permanecem para base e histórico/Stories opcional.
