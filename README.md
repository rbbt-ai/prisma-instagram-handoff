# Instagram Prisma — handoff para Israel

Documento técnico para integrar o Instagram Prisma ao Ravi já existente na VPS.

Leia [o handoff completo](handoff.html) (HTML; baixe e abra no navegador).

## Para o agente do destino

1. Clone este repositório e leia `handoff.html`.
2. Registre SO/arquitetura, versão do Ravi/Bun/Python, usuário do serviço, diretório de estado e backend de credenciais suportado.
3. Informe ao operador esses dados para preparar o pacote compatível de app + broker + registry. **O código está em `app/` e `runtime-extension/`; siga [INSTALL.md](INSTALL.md). Não há instalador universal.** Copiar apenas o app não basta e o bundle inteiro do Mac não deve substituir o runtime da VPS.
4. Prepare e valide a integração sem envios. Credencial, backup SQLite e recibos operacionais são transferidos por canal privado, nunca neste repositório.
5. Combine o corte com o operador: origem parada, estado conciliado, backup consistente, restauração validada e apenas um executor ativo.

## Estado conhecido

App de origem: 0.3.1. Conta: @prisma.rbbt. O post existente não deve ser republicado.
Em 11/12/2026 às 13h57 BRT o monitor parou no primeiro erro, com novas tentativas bloqueadas. Causa específica e efeitos dessa rodada ainda não foram conciliados.
A janela original termina em 11/12/2026 às 23h29 BRT; instalação e migração não renovam essa autorização.

## Conteúdo público e privado

Aqui: código do app 0.3.1, extensão nativa do broker e documentação de integração.
Fora do Git: tokens, banco/ledger, mensagens/comentários, logs, recibos de clientes, configurações locais e credenciais.
Não execute comandos de publicação, processamento ou recuperação por simplesmente ler o documento. As etapas mutantes exigem os limites e a autorização operacional descritos nele.

## Integridade

`SHA256SUMS` registra os hashes da documentação entregue. A instalação na VPS e sua compatibilidade ainda não foram validadas.

## Código-fonte

[App](app/) · [Broker e comandos nativos](runtime-extension/src/) · [Instalação e dependências](INSTALL.md)
