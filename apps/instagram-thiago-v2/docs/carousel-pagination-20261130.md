# Carrosséis: continuação limitada — candidato 0.7.1

Pedido de Thiago: continuar em 30/11/2026 às20h20. Conta: @thiago_freire.
A 0.7 está instalada; esta correção exige ativação posterior.

## Fonte e evidência

- [Meta Graph: paginação](https://developers.facebook.com/docs/graph-api/results/),
  consultada em30/11: next também pode existir em páginas vazias; cursores podem
  deixar de valer quando a coleção muda.
- [SDK oficial Meta 22.0.5, IGMedia](https://raw.githubusercontent.com/facebook/facebook-python-business-sdk/22.0.5/facebook_business/adobjects/igmedia.py):
  coleção GET children. Mantemos API v22, conta fixa, autorização e broker atuais.
- Evidência: evidence/carousel-diagnostic-20261130-1922. Limite3 falhou na
  validação da coleção; limite25 retornou4 filhos. Payload falho não retido.
  Não afirmar que toda API ignora limit. Tratamos respostas excedentes limitadas
  sem descartar linhas, preservando a paginação quando oferecida pela origem.

## Contrato

`media children <post-id> --limit 1..50 [--after cursor]` continua GET-only,
padrão25. Cada invocação faz perfil, proprietário e uma página de children:
3 GETs nominais, mesmos orçamentos40s/20GET e retry transitório limitado.
Não busca automaticamente páginas restantes nem segue URLs de paging.

O broker valida TODOS os filhos antes de retornar até limit itens. Aceita até50
linhas da origem; acima disso, falha. Se sobrar cauda, nextCursor recebe RSC1_
com posição, álbum, limite/cursor da consulta original e hash da ordem/IDs/tipos/
datas. A continuação consulta a mesma página e exige o mesmo hash antes de
devolver outra fatia. URLs rotativas de mídia não entram no hash. Terminada a
cauda, usa o cursor real da próxima página da Meta, se houver. Páginas vazias
com next continuam navegáveis. O limite de saída pode mudar; a consulta à
página de origem conserva o limite anterior enquanto houver cauda.

Cursor local não é credencial, assinatura, snapshot persistido ou autorização.
Cada chamada revalida permissões/conta/propriedade. Formato canônico, somente
campos previstos, até2048 caracteres. Álbum diferente, campo extra, URL,
offset/limite inválidos e versão desconhecida falham antes de segredo/rede.
Não há armazenamento de conteúdo ou tokens no cursor.

CHILDREN_CURSOR_STALE exige recomeçar sem after quando a página muda.
Cursor nativo ausente/inseguro/sem avanço ou cursor local grande demais falha
fechado. O hash protege a continuação dentro da mesma página; não promete
snapshot atômico nem estabilidade entre páginas distintas da Meta.

Saída mantém items/pagination/provenance. Pagination acrescenta providerReturned
e offset, preservando os campos existentes. Filhos continuam sem contadores;
as métricas do álbum não pertencem individualmente a cada filho.

## Aceitação

Fixtures: quatro itens/limite3=>3+1; limite1=>quatro páginas; cauda antes do cursor
nativo; ordem/identidade/tipo alterados; URL rotativa; cursor malicioso; propriedade
negada;50/51 linhas; cursor longo/sem avanço; segredo não exposto. App, cópia nativa,
CLI e alias QA devem concordar. Teste nunca consulta Meta automaticamente.
Prova real após ativação: carrossel observado, limite3, duas chamadas, quatro IDs
únicos; parar no primeiro erro. Requer nova combinação de instalação/restart.

Amostra recente é critério separado: último post observado28/05 e novembro vazio.
Preparar roteiro não cria amostra. Não mudar a janela nem publicar para fabricar
validação. Análises com conteúdo não vazio permanecem pendentes.
