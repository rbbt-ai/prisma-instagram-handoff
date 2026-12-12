> Estado da fonte 0.4.0: nove leituras nativas (as sete básicas + Stories).
> Em 29/10 às 19h33 health remoto pelo broker passou uma vez; a autorização
> do Keychain não persistiu. O app instalado continua 0.3.0 até ativação do
> candidato de Stories. O novo broker requer instalação e reinício coordenado.
> As seções de candidato/ACL abaixo são histórico das revisões anteriores.


# Integração nativa no broker Ravi

Em 29/10/2026, a instalação Ravi 3.261019.3 não contém a extensão histórica do Instagram. A conexão `instagram:thiago-v2` já existe, ativa, com escopo `read`; não repetir provisionamento. O contrato `apps/builder` foi recuperado da fonte oficial exata da versão instalada e reindexado.

## Adaptação compatível, ainda não instalada

O pacote fonte 0.2.0 usa `ravi credentials instagram-thiago-v2 read --params-json <invocação> --json`. O novo comando segue o fluxo normal CLI/gateway/contexto, conforme as integrações nativas da versão atual. `credentials connections add` e `credentials broker exec` permanecem `CliOnly`; não existe exceção de transporte, acesso privado a provisioning nem alteração de permissões globais.

O broker aceita somente sete operações GET, conta e página fixas. Verifica contexto vigente, `read:instagram.thiago-v2:read`, `use:credential:instagram:thiago-v2`, `execute:instagram:read`, conexão, backend, estado, escopo e propriedade da mídia. `--dry-run` valida sem resolver segredo nem chamar a Meta. O segredo é lido somente dentro do broker e nunca devolvido ao app. Auditoria não contém resposta da Meta nem credenciais. Métrica ausente permanece `null`.

A política é específica dessas leituras limitadas; a política genérica de credenciais permanece intacta. O adaptador preserva a exigência de aprovação quando uma política a exigir. A autorização do usuário para leitura não concede publicação, DM, anúncios ou acesso a outras contas.

## Dependências de ativação

O código adaptado está no checkout isolado `runtime-3.261019.3`, base `0fec647b59a995b58b01be5d29b6ee97eb4271b5`. Não substituir a instalação por bundles de setembro ou pelos patches históricos de outubro. O bundle atualmente instalado inclui uma correção local de diagnóstico de outro app; sua preservação precisa ser conferida no candidato e no recibo da implantação.

A inspeção de 29/10 leu apenas metadados do Keychain. O item existe, mas a ACL de leitura confia somente em `swift-frontend`; o leitor `/usr/bin/security` usado pelo broker não aparece autorizado. A configuração de acesso precisa ser resolvida pelo operador no macOS, sem extração do token, substituição do leitor para aproveitar outra autorização, nem alteração automática da ACL.

Uma atualização do daemon exige reinício do serviço compartilhado; a regra do workspace proíbe usar reinícios globais para contornar bloqueios. Não ativar o candidato nem reiniciar sem resolver essa restrição com o operador.

## Evidências e validação real

As provas locais de CLI/gateway usam somente credencial fictícia e HTTP injetado. Elas não homologam a Meta. A rodada real mais recente, `evidence/phase-02-20261029/live-validation.json`, parou com `BROKER_ADAPTER_UNAVAILABLE` antes da Meta, com zero requisições. O recibo de cadastro de 14/10 comprova provisionamento; seu roteiro final passou no health remoto e falhou em profile. Não há aprovação completa das sete operações.

Após ativação e autorização local do backend, executar `bun app/tests/live-validation.ts <novo-relatorio.json>`. O roteiro usa somente o alias instalado, preserva evidências anteriores, verifica procedência e não grava comentários, autores, cursores ou chaves de contexto. `health` local não autentica na Meta.

Limites: leitura do backend até 15 segundos; adaptador até 40 segundos e 20 chamadas; transporte nativo até 60 segundos; subprocesso do app até 65 segundos; alias externo até 120 segundos. Nenhum retry em erro de autenticação/permissão.
