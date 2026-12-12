import { AppError, OPERATIONS, ACCOUNT_ID, validateInvocation, type Invocation } from './contract.ts';
import type { BrokerClient } from './ravi-port.ts';
export const HELP=`X-One Ads 0.1.0 — consultas na conta ${ACCOUNT_ID}
Usage: ravi ads-xone <health|account|campaigns|adsets|ads|insights> [options]
USE: ler identidade, estrutura e desempenho da conta X-One autorizada.
NÃO USE: outras contas, publicações, mensagens, status/orçamento ou gasto.
Options:
  --json                Envelope ads-xone.result/v1; sucesso/erro sanitizado.
  --help, -h            Este contrato; não acessa credencial ou rede.
  --local               Health local (padrão), sem segredo ou chamada Meta.
  --remote              Somente health: verifica identidade real via Meta.
  --limit <1..50>       Uma página; padrão 25; campaigns/adsets/ads/insights.
  --after <cursor>      Cursor da resposta, com a mesma consulta e limite.
  --since <YYYY-MM-DD>  Obrigatório em insights; data inicial inclusiva.
  --until <YYYY-MM-DD>  Obrigatório em insights; data final inclusiva.
  --level <value>       Insights: account (padrão), campaign, adset, ad.
LIMITES: janela 1–31 dias, últimos 90 dias, até hoje UTC; Meta usa timezone da
conta. Até 2 GET/28s de HTTP; sem retry automático. Página vazia pode ter próxima.
OUTPUT: success, operation, data, provenance; erro: error.code/message/retryable.
Exit 0 sucesso; 1 execução/negação; 2 uso inválido. Sem freio de escrita: só GET.
Métricas e dinheiro são strings decimais na moeda da conta; ausente=null.
Não somar alcance ou actions; relatório é uma página, atribuição padrão do provider.
EXAMPLES:
  ravi ads-xone health --local --json
  ravi ads-xone campaigns --limit 3 --json
  ravi ads-xone insights --since 2026-11-23 --until 2026-11-30 --level campaign --limit 3 --json
ON ERROR: AUTH_* → operador revisa conexão meta-ads:xone no terminal; nunca token
no chat. PROVIDER_CURSOR_INVALID → recomeçar sem --after. RATE_OR_SERVICE_LIMIT
→ reduzir janela e aguardar. BROKER_ADAPTER_UNAVAILABLE → combinar ativação.
PIPELINE: App Router → contexto-filho → CLI → broker → Meta; sem fallback legado.
FONTES: docs/SPEC.md, Meta Marketing API v25.0 (01/12/2026).
`;
export async function runCli(argv:string[], broker:BrokerClient, print=(s:string)=>console.log(s)):Promise<number> {
  let operation='unknown';
  try {
    if (!argv.length||['help','--help','-h'].includes(argv[0]!)||argv.includes('--help')||argv.includes('-h')) {print(HELP);return 0;}
    operation=argv[0]!;
    if (!(OPERATIONS as readonly string[]).includes(operation)) throw new AppError('INVALID_ARGUMENT');
    const input:Record<string,unknown>={operation};let remote=false,local=false;const seen=new Set<string>();
    for (let n=1;n<argv.length;n++) {
      const flag=argv[n]!;
      if (flag==='--json') continue; // Router may append the same formatting flag.
      if (seen.has(flag)) throw new AppError('INVALID_ARGUMENT');seen.add(flag);
      if (flag==='--remote'||flag==='--local') {
        if (operation!=='health') throw new AppError('INVALID_ARGUMENT');
        remote=remote||flag==='--remote';local=local||flag==='--local';continue;
      }
      if (!['--limit','--after','--since','--until','--level'].includes(flag)) throw new AppError('INVALID_ARGUMENT');
      const value=argv[++n];if (!value||value.startsWith('--')) throw new AppError('INVALID_ARGUMENT');
      if (flag==='--limit'&&!/^\d+$/.test(value)) throw new AppError('INVALID_ARGUMENT');
      input[flag.slice(2)]=flag==='--limit'?Number(value):value;
    }
    if (remote&&local) throw new AppError('INVALID_ARGUMENT');validateInvocation(input);
    if (operation==='health'&&!remote) print(JSON.stringify({schema:'ads-xone.result/v1',success:true,operation,data:await broker.health(),provenance:null}));
    else print(JSON.stringify({schema:'ads-xone.result/v1',success:true,operation,...await broker.execute(input as Invocation)}));
    return 0;
  } catch (error) {
    const e=error instanceof AppError?error:new AppError('INTERNAL_ERROR');
    print(JSON.stringify({schema:'ads-xone.result/v1',success:false,operation,error:{code:e.code,message:e.message,retryable:e.retryable}}));
    return e.exitCode;
  }
}
