# Integração do código Prisma 0.3.1

## Conteúdo

- `app/`: snapshot do app do deployment Prisma 0.3.1, CLI, manifesto, schemas e skill.
- `runtime-extension/src/`: provider nativo e classes de comando a integrar ao código do Ravi de destino. `campaign.ts` usa a fonte de release com textos fixos, sem ativar variações experimentais.

## Verificação local do app

```sh
cd app
bun install
bun run typecheck
bun cli.ts --help
```

## Integração no Ravi existente

1. Conferir a versão e arquitetura do Ravi de destino. Este diretório é uma extensão de fonte, não um runtime completo ou bundle independente.
2. Integrar os arquivos de `runtime-extension/src/` nos caminhos equivalentes do runtime. Eles importam os serviços existentes de contexto, permissões, store/auditoria de credenciais, paths, decorators de comandos e tipos de router. Não substituir esses serviços por stubs nem retirar verificações.
3. Registrar as classes dos dois arquivos `cli/commands/instagram-prisma*.ts` pelo mecanismo de descoberta/registro da versão instalada. Regenerar registry/SDK conforme o build desse runtime. Validar comandos `credentials instagram-prisma` e `credentials instagram-prisma-campaign` sem chamadas mutantes.
4. Adaptar `readPrismaKeychainToken` e `INSTAGRAM_SECRET_REF` ao backend de segredos suportado no destino: a implementação fornecida usa `/usr/bin/security` do macOS. Preservar autorização, escopos, isolamento e auditoria. Não colocar o token no código ou no Git.
5. Cadastrar conexão `instagram:prisma` pelo fluxo nativo do operador, com conta `17841420137586049` / `@prisma.rbbt` e escopos locais `read,publish,comments,messages`; validar separadamente os direitos reais Meta.
6. Instalar `app/` pelo mecanismo de Apps do Ravi de destino (consultar seu help/skill). Conferir manifesto e alias antes das leituras controladas. Não executar publish/run/recovery para testar instalação.
7. Seguir o corte descrito no handoff: estado privado consistente, conciliação da falha, origem parada, destino inicialmente desativado. Monitor e migração do banco são etapas separadas.

Não há instalador universal: versão e backend da VPS ainda não foram informados. O código está disponível para o agente realizar a integração; a compatibilidade e a operação na VPS não estão homologadas.
Documentos em `app/docs/` são históricos; o estado do handoff/README prevalece sobre frases antigas de pré-ativação.
