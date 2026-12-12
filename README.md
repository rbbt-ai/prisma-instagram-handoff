# Rbbt Social — código completo disponível e handoff

Este repositório foi ampliado em 12/12/2026 a pedido de Thiago para entregar **todo o código dos módulos Social existentes**, além da fonte das 79 tools MCP legadas. O nome do repositório foi preservado para manter os links já enviados.

**Código completo disponível não significa 79 tools nativas prontas.** Há 47 operações de domínio distribuídas entre quatro apps (incluem capacidades repetidas por conta), mais 12 utilitários. Das 79 tools legadas, 28 têm equivalente na fonte nativa, 4 têm cobertura limitada à campanha Prisma, 35 ainda não têm equivalente nativo, 11 dependem de viabilidade/contrato e 1 foi marcada para retirada. A cobertura restrita inclui uma função historicamente condicional; não significa liberação genérica.

## Conteúdo

- `app/`: Prisma 0.3.1, snapshot preservado da release com textos fixos, 9 operações.
- `apps/instagram-thiago-v2/`: Social orgânico 0.7.1, 25 operações, schemas, skills, testes e roteiros de aceitação.
- `apps/instagram-rbbt/`: Instagram Rbbt 0.1.0, 7 operações e testes.
- `apps/ads-xone/`: anúncios X-One 0.1.0, 6 operações de leitura e testes.
- `runtime-extension/src/`: brokers e comandos nativos dos quatro apps. Depende dos serviços do Ravi de destino.
- `development/prisma-variants/` e `development/prisma-variants-native/`: fonte local Prisma com variações de texto e respectivos testes; **não é a versão instalada nem substitui automaticamente `app/`**.
- `legacy-reference/`: fonte das 79 tools e dependências locais genéricas para estudo/migração, sem configurações de clientes. Não é uma integração nativa validada.
- [Operações nativas](docs/native-operations.json), [matriz das 79 tools](docs/tool-coverage.csv) e [inventário original](docs/legacy-inventory.csv).
- [Guia completo de integração](docs/SOCIAL-INTEGRATION.md), [instalação Prisma](INSTALL.md) e [handoff operacional Prisma](handoff.html).

## Comece aqui, agente da VPS

1. Leia `docs/SOCIAL-INTEGRATION.md` e a matriz antes de instalar.
2. Identifique versão/arquitetura do Ravi, Bun e backend de segredos do destino. O código nativo usa Keychain macOS na origem: essa fronteira exige adaptação ao cofre suportado na VPS.
3. Preserve contas e limites dos contratos. Copiar uma função para Prisma não autoriza acessar Thiago/Rbbt/X-One nem torna o código genérico/multi-conta.
4. Integre os brokers e comandos usando os serviços reais de contexto, permissões e auditoria do Ravi; não substitua o runtime pelo bundle do Mac.
5. Valide com fixtures, depois combine ativação e aceitação real com o operador. Este repositório não homologa a VPS.

## Estado e dados privados

Prisma tem publicação existente e ledger privado; não republicar. Em 11/12 às 13h57 BRT o monitor parou no primeiro erro e os efeitos dessa rodada ainda exigem conciliação. A janela original terminou em 11/12 às 23h29 BRT. Instalação não renova a autorização nem permite um segundo executor.

Tokens, configuração de clientes, banco/ledger, logs, recibos e mensagens reais ficam fora do Git. Monitor local e migração de estado são etapas operacionais separadas descritas no guia. As fontes experimentais e legadas não são ativadas por este pacote.

`SHA256SUMS` cobre os arquivos distribuídos (exceto o próprio arquivo e `.gitignore`). A verificação offline está documentada em `docs/VALIDATION.md`.
