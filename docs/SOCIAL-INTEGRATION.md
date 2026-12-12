# Integração do Social no Ravi de destino

## Superfícies e estado da origem

- `instagram-thiago-v2`, 0.7.1: 25 operações de domínio. Leituras orgânicas, comentários, insights, histórico, busca, audiência, análises e Stories. Há provas reais limitadas na origem, mas Stories e modos que exigem conteúdo recente ainda não estão amplamente homologados. A conta é fixa no contrato. Não confundir fonte presente com todas as operações validadas em produção.
- `instagram-rbbt`, 0.1.0: 7 operações de domínio. Perfil, feed, último post, comentários, insights, overview e health. Há evidência histórica de leituras, sem homologação ampla de autenticação/fluxos.
- `ads-xone`, 0.1.0: 6 operações de leitura. Health, conta, campanhas, conjuntos, anúncios e insights por nível. Candidato na origem; não instalado/homologado. Não inclui criação de campanhas, alteração de orçamento ou gasto.
- `instagram-prisma`, 0.3.1: 9 operações. Perfil/feed/health e campanha fixa: status, publish, run, pause, recover-reply, resume. O broker publica apenas o conteúdo aprovado; DM confirmada precede resposta, com ledger e bloqueio de escrita incerta. A release de referência usa textos fixos.

Os 47 comandos de domínio não são 47 equivalentes distintos das 79 tools: há operações repetidas entre contas e operações de histórico/campanha que não correspondem 1:1 ao legado.

## Integração dos brokers

Copiar apenas as pastas dos apps não basta. Integrar `runtime-extension/src/credentials/providers/` e os cinco arquivos `runtime-extension/src/cli/commands/instagram-*.ts`/`meta-ads-xone.ts` nos caminhos equivalentes do Ravi. O helper compartilhado `credentials/instagram-keychain-read.ts` também é necessário.

Importações externas à extensão são contratos do host: contexto CLI, decorators/registry, permissões, store/tipos/auditoria de credenciais, router, paths e serviços de teste. Devem vir do Ravi instalado, com compatibilidade revisada. Não há stubs nem runtime completo neste repo. Testes `runtime.test.ts` devem ser executados dentro do checkout do host após integração; não são testes standalone.

Registrar as classes decoradas no mecanismo da versão de destino, atualizar os comandos remotos correspondentes e regenerar registry/SDK/OpenAPI segundo o build do host. Comparar os schemas retornados pelos comandos com os manifests. Não sobrescrever arquivos compartilhados do runtime com versões integrais do Mac.

O adaptador de segredos da origem usa `/usr/bin/security`; adaptar para o broker/cofre suportado na VPS, preservando contexto, autorização, conexão, escopos e auditoria. Registrar cada conexão separadamente e manter a identidade fixa. Não retornar segredo ao app nem inserir token no manifesto, argv, log, configuração versionada ou conversa.

## Instalação e validação offline

Em cada diretório `apps/instagram-thiago-v2`, `apps/instagram-rbbt` e `apps/ads-xone`:

```sh
bun install --frozen-lockfile
bun run typecheck
bun test tests
bun cli.ts --help
```

O teste de paginação orgânica usa o adaptador em `runtime-extension/`; preservar a estrutura do repositório. Os arquivos `tests/live-*.ts` são roteiros de aceitação real, **não** testes a executar automaticamente. Os arquivos `*.test.ts` usam fixtures. `development/prisma-variants` tem sua própria suíte para a fonte experimental e não substitui a release fixa em `app/`.

Depois da integração no host, validar manifestos, alias públicos com transporte fake, contexto-filho negado/permitido, ausência de credencial, erros, schemas e regressões. A aprovação offline não valida acesso Meta, conta, cofre ou escopos reais no destino. Só depois executar a aceitação limitada combinada com o operador.

## Migração de operação e automação

O worker instalado no Mac tem caminhos e configuração privados e não deve ser copiado literalmente. Recriar o agendamento com o mecanismo nativo da VPS após conciliar o incidente e obter a nova janela de operação. O worker deve usar `campaign.run` pelo alias autorizado, limite por chamada, executor único e parada no primeiro erro/resultado incerto. Não retirar locks nem repetir envios para testar.

Para Prisma: parar a origem, conciliar escritas incertas, produzir backup SQLite consistente incluindo estado necessário, transferir por canal privado, validar restauração e deduplicação. Preservar campanha, mídia publicada, cursor, ledger, recibos e bloqueios. Ativar apenas um executor depois do aceite; instalação não autoriza republicação, DMs genéricas nem a retomada do cron expirado.

## Legado e desenvolvimento restante

`legacy-reference/mcp/instagram_mcp.py` conserva as 79 definições originais. `config/tenant_loader.py`, `infra/scripts/verify_isolation.py` e o schema de tenant são dependências genéricas incluídas. Configurações reais de tenants e allowlist são privadas e não acompanham a fonte. Não retirar a validação de isolamento para fazê-la iniciar.

A matriz `tool-coverage.csv` distingue equivalente nativo, cobertura apenas de campanha, pendência nativa, condicional e retirada. O legado usa contratos antigos, contém problemas conhecidos de paginação/erros/compatibilidade e não deve ser registrado como 79 ferramentas prontas. A presença da fonte entrega material para migração, não aprovação para execução. Revisar endpoints/permissões com documentação oficial atual ao implementar cada operação. O export não inclui uma nova implementação das funções pendentes.
