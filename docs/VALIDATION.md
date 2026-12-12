# Verificação do pacote — 12/12/2026

Executados sobre as cópias exportadas, com dependências instaladas sem scripts de instalação:

- Instagram Thiago: typecheck, 143 testes e CLI help passaram.
- Instagram Rbbt: typecheck, 41 testes e CLI help passaram.
- Ads X-One: typecheck, 56 testes e CLI help passaram.
- Fonte de desenvolvimento Prisma: typecheck, 70 testes e CLI help passaram.

Total: **310 testes com fixtures, zero falhas**. Os lockfiles dos módulos acompanham o pacote. O teste de carrossel foi ajustado apenas para o caminho relativo do broker exportado.

A release fixa Prisma em `app/` e seu broker já exportado foram preservados. Esses 70 testes Prisma validam a fonte experimental exportada separadamente, não uma instalação ou ativação nova da release.

A fonte Python legada foi conferida por hash contra a origem, analisada sintaticamente sem importá-la/executá-la, e as 79 funções decoradas foram comparadas com o inventário. Os JSONs distribuídos foram analisados. Foram verificados padrões de credenciais, arquivos operacionais proibidos e integridade do pacote. Literais de token nos testes são fixtures.

Não foram feitos: chamadas Meta, leituras de credencial, instalação/restart, publicação no Instagram, DMs, migração de banco ou ativação de cron. Os testes nativos dependentes do host não foram repetidos fora do runtime; a integração e os testes no Ravi da VPS continuam necessários.
