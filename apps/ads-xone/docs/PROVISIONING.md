# Conexão de anúncios — procedimento local do operador

Ainda não executado. O registro `meta-ads:xone` não existia no diagnóstico de
01/12/2026. A variável legada declarada não prova validade ou ads_read.

O cadastro nativo `ravi credentials connections add` é `@CliOnly`: deve rodar no
Terminal do Mac do operador, sem contexto de agente. Não remova contexto de uma
sessão do Ravi para contornar esse gate. Não envie tokens ao chat.

1. No Acesso às Chaves do Mac, criar um item de senha genérica para serviço
   `ravi.credentials`, conta `meta-ads:xone`. Colocar o token de anúncios
   autorizado diretamente na senha desse item, somente no Mac. O valor deve
   ser o token ADS_ACCESS_TOKEN, não o token de Instagram. Não alterar itens
   existentes; se o item já existir, reconciliar antes de sobrescrever.
2. No Terminal do operador, registrar somente os metadados/referência:

   `ravi credentials connections add --provider meta-ads --connection xone --backend keychain --scope ads_read --label 'X-One Ads leitura' --secret-ref keychain:ravi.credentials/meta-ads:xone --json`

3. Após o pacote ativado, `ravi ads-xone health --local --json` valida configuração;
   `health --remote` consulta a identidade. Se o macOS pedir senha, autorizá-la
   diretamente no Mac. Não alterar ACL por script e não presumir persistência.

O caminho `--secret-stdin` do runtime 3.261019.3 usa internamente argumentos de
processo no writer Keychain. Por isso o roteiro usa entrada na interface do Mac
e cadastro de referência existente; não passa token a argumentos ou arquivos.
Isto é limitação do writer existente, que não foi modificado nesta entrega.

Aceitação real proposta: health remoto (1GET), campaigns/adsets/ads limite3
(2GET cada), insights nível account período fechado de7dias (2GET): até9GET.
A resposta health já inclui a conta; não repetir account sem necessidade.
Parar no primeiro erro/prompt repetido. Não testar outras contas como alternativa.
Nova ativação e UM reinício do daemon compartilhado precisam ser combinados.
