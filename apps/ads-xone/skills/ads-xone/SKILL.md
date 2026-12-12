---
name: ads-xone
description: Consulta conta, campanhas, conjuntos, anúncios e resultados da X-One no Rbbt Social. Somente leitura, conta fixa act_648200324708229, broker gerenciado.
---

# X-One Ads

Leia `ravi ads-xone help` para limites, comandos e recuperação. Só opere a conta
explicitamente autorizada `act_648200324708229`. Instagram orgânico de Thiago
continua em `ravi instagram-thiago-v2`; esta skill não troca o alvo do piloto.

Comandos:
- `ravi ads-xone health --local --json`: contexto e configuração, sem Meta.
- `ravi ads-xone health --remote --json`: identidade real (1 GET).
- `ravi ads-xone account --json`: conta, moeda, timezone e status.
- `ravi ads-xone campaigns --limit 3 --json`
- `ravi ads-xone adsets --limit 3 --json`
- `ravi ads-xone ads --limit 3 --json`
- `ravi ads-xone insights --since 2026-11-23 --until 2026-11-30 --level account --limit 3 --json`

Use datas atuais escolhidas pelo operador e leia `provenance`/`range` antes de
comparar. Datas inclusivas, timezone da conta; moeda da conta; valores decimais
strings; ausente=null. Uma página não é a conta inteira. Não somar alcance,
frequência, taxas ou categorias de actions; atribuição padrão não homologada.
Copie `pagination.nextCommand` para continuar; cursor só vale com a mesma consulta.
Página vazia pode ter continuação. Máximo50 linhas,2 GET; sem retry automático.

App não publica, modera, envia mensagens, cria campanhas, muda status/orçamento
ou gasta. Não aceita outra conta, endpoint ou token. Nunca execute o sync legado
como fallback. AUTH_* ou permissão negada: pare e peça ao operador revisar a
conexão gerenciada no Mac, sem token no chat. Não altere ACL/identidade/leitor.
BROKER_ADAPTER_UNAVAILABLE: combinar instalação/reinício compartilhado após
candidato revisado. Manifest/check/teste simulado não homologa acesso real.

Na primeira validação: acompanhe health remoto, pare no primeiro erro ou janela
repetida; depois listas limit3 e insights em período fechado. Registre contagens
e origem, nunca payloads com credenciais ou URLs internas do provider.
