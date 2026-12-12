emp# Cadastro local — ainda não executado

Não reutilizar a conexão pessoal instagram:thiago-v2. A fonte histórica indicada para @rbbtlab é INSTAGRAM_ACCESS_TOKEN em /Users/thiagofreire/rbbt_social_thiago/.env, mas o projeto está configurado para Thiago e a autorização atual desse token para Rbbt é desconhecida. O operador deve escolher um token com acesso ao @rbbtlab; eventual credencial inválida ou de outra conta deve falhar sem fallback.

No Acesso às Chaves, criar item de senha genérica, nome/serviço ravi.credentials, conta instagram:rbbt, senha igual ao token bruto autorizado de Instagram. Não colocar JSON nem senha do Instagram nesse campo. Não sobrescrever um item existente sem conciliar. Nenhum segredo deve ir para chat, argv, logs ou arquivos novos. A entrada ocorre somente no Mac.

No Terminal do operador, registrar a referência:

```sh
ravi credentials connections add --provider instagram --connection rbbt --backend keychain --scope read --label 'Rbbt Instagram leitura' --secret-ref keychain:ravi.credentials/instagram:rbbt --json
```

Esse comando é @CliOnly. Não remover contexto do agente, alterar identidade, escrever no banco diretamente nem automatizar o Terminal para contornar. O writer --secret-stdin atual usa token em argv internamente; preferimos entrada manual no Keychain e cadastro somente da referência.

Após cadastro, metadata pode ser verificada pelo agente. Ativação exige instalar o candidato revisado e combinar um reinício do daemon compartilhado. Primeiro teste remoto: uma health (1GET), com observação do operador para janela. Se passar e não repetir prompt, perfil (1GET) e feed limite3 (2GET); total nominal4GET. Parar no primeiro erro/prompt repetido/identidade divergente. Depois, outras quatro leituras com amostra própria definida; não executar automaticamente scripts legados.
