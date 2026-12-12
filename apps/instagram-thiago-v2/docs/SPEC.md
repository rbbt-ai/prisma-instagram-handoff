---
id: apps/instagram-thiago-v2
title: Instagram Thiago V2
kind: capability
domain: apps
capability: instagram-thiago-v2
status: draft
normative: true
---

# Base de leitura do Instagram pessoal

Conta fixa @thiago_freire. A fase 02 implementa CLI Bun/Commander, manifesto, schemas, isolamento e adaptador de leitura interno ao broker. A integração nativa está instalada e a conexão foi reconciliada em 14/10/2026. A aceitação real é registrada em evidence/phase-02-20261014/live-validation-final.json; somente passed=true com cobertura completa comprova sua conclusão.

## Regras

- O CLI MUST usar o App Router e contexto-filho mínimo. Não importar runtime privado nem receber segredos do provider.
- O provider adapter MUST executar dentro do broker após identidade, uso de conexão, ação de leitura, metadata ativa, escopo e política nativa da invocação.
- A integração MUST preservar aprovação exigida pela política; flags do CLI não satisfazem aprovação. Política ausente MUST bloquear antes do segredo. Dry-run MUST preservar as verificações e nunca resolver segredo ou executar HTTP.
- Provisionamento interno e execução de ação MUST ser entregas separadas, ambas comprovadas pelo caminho público autorizado. CliOnly MUST NOT ser removido como forma de expor transporte de segredo ao gateway público.
- O adaptador MUST aceitar somente GET no host Meta fixo e na versão declarada, com recursos próprios e limites.
- O app MUST recusar publicação de outra conta antes de ler seus comentários/insights.
- Métrica ausente MUST permanecer null com motivo; zero só quando retornado numericamente pela origem.
- Carrossel MUST consultar o objeto do álbum; não calcular alcance por média dos filhos.
- Os resultados MUST registrar conta, fonte, versão, coleta, período da métrica e disponibilidade.
- Listas MUST ter limite 1–50, cursor seguro e cobertura de página explícita. Não devolver paging URLs do provider.
- Erros MUST ser tipados, sanitizados e não-zero. Testes simulados MUST ser identificados. Timeout de processo MUST ser identificado como RAVI_TIMEOUT, sem classificá-lo como JSON malformado. O limite do roteiro externo MUST incluir a sobrecarga do alias além dos comandos internos e do orçamento Meta.
- Sem storage, events ou UI nesta fase; decisões em docs/implementation.json. Snapshots pertencem à fase 03.
- Nenhuma ação de escrita Instagram está declarada nesta versão.

## Validação

`bun run check`, `ravi apps check instagram-thiago-v2 --json`, testes pelo alias em pacote QA com provedor fake e prova negativa de autorização. Consultas GET de aceitação usam exclusivamente o alias de produção, com contexto filho, conta e origem conferidos; relatório registra cobertura, formatos, paginação e limitações sem comentários/autores/cursores.


## Análise e histórico v0.3.0

As seis operações em docs/expansion-20261029.md usam apenas as sete leituras já permitidas. Na versão 0.3.0 o contrato do broker permanecia fechado nas sete operações. Histórico pertence à SQLite do app, não ao banco Ravi; permissão separada para captura, contexto verificado antes do armazenamento, idempotência por chave, sem snapshot parcial em falha. Comparações MUST preservar ausências e a interseção das amostras. Nenhuma fonte sintética pode ser apresentada como homologação real.


## Stories v0.4.0

Contrato em docs/stories-20261029.md. `stories.list` e `stories.insights` ampliam
a allowlist do broker de sete para nove operações GET e o app de 13 para 15.
O adaptador MUST conferir a conta antes da lista e proprietário/formato STORY
antes de consultar métricas. IDs de Story e de publicação são argumentos
separados. Páginas MUST ser limitadas e nunca expor URLs de paginação do provider.
Story indisponível MUST NOT ser afirmado como expirado sem evidência específica.
Métricas indisponíveis MUST permanecer null. Falhas de permissão e autenticação
MUST NOT virar sucesso parcial. O app MUST detectar broker anterior sem suporte
às operações antes de solicitar uma leitura autenticada de Stories.
Não há nova persistência, UI, events, artifacts, rotina ou escrita na Meta.
A fonte e os testes não comprovam ativação nem aceitação real.


## Conta e mídia v0.5.0 — 24/11/2026

Estado da entrega 0.5.0: candidata, NÃO instalada. Stories adiado por Thiago às
16h43. Contrato em docs/organic-20261124.md. Quatro operações adicionais,
19 de domínio e 13 leituras nativas no código. Produção permanece0.3.0/13.
`account.insights` MUST usar total_value e janela explícita; nunca somar séries
de alcance ou aceitar resposta de outra métrica/período como um total.
`audience.followers` MUST separar followers_count atual de follows_and_unfollows
no intervalo; preservar categorias e não inferir saldo/estoque histórico.
`media.details` e `media.children` MUST validar proprietário; children MUST
exigir álbum próprio antes do GET e excluir campos não suportados por filhos.
Datas/IDs inválidos MUST falhar antes de resolver segredos. Broker antigo MUST
ser detectado antes da consulta autenticada. Código100 não comprova suporte
nem ausência de dados; respostas parciais não homologam a operação inteira.
API v22.0 preservada; testes sintéticos não comprovam permissões/versão na conta.


## Demografia e análises v0.6.0 — 24/11/2026

Fonte candidata com 24 operações de domínio e 16 leituras nativas. Produção
permanece 0.3.0/13; Stories adiado. Contrato em docs/audience-20261124.md.
Demografia MUST manter o timeframe e as categorias do provider, limitar a 45
categorias e identificar a amostra parcial. Supressão/vazio MUST NOT virar zero.
Mídia recente MUST distinguir a janela de publicação das métricas lifetime;
a página vazia filtrada MUST preservar a paginação e a cobertura incompleta.
Analytics recent/hashtags MUST examinar no máximo quatro posts por chamada,
respeitando 20 GET/40 segundos e propriedade antes dos insights. Hashtags MUST
ser normalizadas e deduplicadas por post; grupos sobrepostos não são aditivos.
Soma de alcance por posts MUST NOT ser descrita como audiência única.
Razões de engajamento MUST preservar a janela, métricas de origem e fórmula;
dado ausente ou denominador zero MUST retornar null com motivo. Razões podem
superar 1 e MUST NOT ser chamadas de taxas oficiais ou porcentagem de pessoas.
Falhas de autorização/estrutura/rede MUST NOT virar resultado parcial de sucesso.
Novos comandos MUST detectar suporte no broker antes de pedir leitura autenticada.
Sem nova persistência, rotina, grants ou escritas externas. Prova simulada não
comprova elegibilidade, versão ou resultado real da conta.


## Rankings, formatos e consolidação v0.7.0 — 26/11/2026

Contrato em docs/reporting-20261126.md. Fonte com 25 operações, sem novo GET
nativo (16 mantidos). Top/formats sem datas MUST preservar o modo de contadores;
com datas MUST exigir intervalo completo e limitar a quatro posts por página.
Rankings MUST manter empates estáveis, ausentes no fim e zero distinto de null.
Comparações MUST exibir denominadores/ausências e alcance de posts não único.
Analytics overview MUST executar no máximo três leituras independentes, sem
repetir analytics.recent para calcular ranking e formatos. Cada componente MUST
preservar origem, janela e timestamps. Não afirmar snapshot atômico, nem somar
períodos diferentes. Falha de qualquer leitura MUST impedir sucesso consolidado;
resultado parcial é permitido para métrica indisponível, nunca para erro auth.
O roteiro real MUST exigir alias, contexto-filho, conta/versão e origem fresca
não sintética, e só persistir metadados sanitizados. Cobertura de transporte e
disponibilidade de dados são distintas; pendências MUST impedir passed=true.
Não escrever em Instagram, histórico ou Keychain durante a homologação deste
bloco. Evidência existente MUST ser preservada ao escolher novo relatório.

## Continuação de carrossel v0.7.1 — 30/11/2026

Contrato: docs/carousel-pagination-20261130.md. Uma resposta de até50 filhos
MUST ser validada inteira antes de limitar a saída. Excedentes MUST continuar
acessíveis por cursor; não truncar e avançar diretamente ao próximo cursor Meta.
Cursor local MUST vincular álbum, página original e hash da ordem/IDs/tipos/datas.
Continuação alterada MUST falhar com CHILDREN_CURSOR_STALE. Cada chamada MUST
reautorizar e verificar propriedade; cursor não concede autoridade. URLs de
paginação MUST NOT ser executadas. Fonte acima de50 ou cursor fora do contrato
MUST falhar fechado. Não anunciar homologação sem teste real após ativação.
