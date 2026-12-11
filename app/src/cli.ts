import { Command, CommanderError } from 'commander';
import { APP_ID, USERNAME, AppError, OPERATIONS, failure, validateInvocation, type Invocation, type Json, type Operation } from './contract.ts';
import { RaviCampaignClient, type CampaignClient } from './campaign-port.ts';
import type { CampaignInput } from './campaign.ts';
import type { BrokerClient } from './ravi-port.ts';

const titles: Record<Operation, string> = {
  health: 'Inspeciona conexão local; --remote verifica a conta na Meta.', profile: 'Lê perfil e contadores atuais.', feed: 'Lista uma página de publicações próprias.'
};
export async function runCli(args: string[], broker: BrokerClient, output = (text: string) => console.log(text), campaign: CampaignClient = new RaviCampaignClient()): Promise<number> {
  let operation: string = 'unknown';
  let planned = false;
  const program = new Command().name(APP_ID).description('Instagram de @prisma.rbbt · leituras e campanha aprovada.').exitOverride();
  program.configureOutput({ writeOut: output, writeErr: () => {}, outputError: () => {} });
  program.addHelpText('after', '\nUSE: perfil e publicações da conta autorizada.\nNÃO USE: outras contas, campanhas arbitrárias ou anúncios. Escritas somente em campaign.\nEXAMPLES:\n  ravi instagram-prisma profile --json\n  ravi instagram-prisma feed --limit 5 --json\nON ERROR: health mostra conexão e dependência de integração; falha de autorização não deve ser contornada.\nFONTES: contrato apps/builder e docs/SPEC.md, revisão Prisma 2026-12-10.\nJSON: {schema,success,app,op,account,data,provenance}; exit 0 sucesso, 1 execução, 2 uso, 3 bloqueio de política.');
  for (const op of OPERATIONS) {
    const cmd = program.command(op);
    cmd.description(titles[op]).option('-j, --json', 'Retorna um único envelope JSON (padrão: saída humana).');
    if (op === 'feed') cmd.option('-l, --limit <integer>', 'Máximo de itens; inteiro de 1 a 50.', '3').option('-a, --after <cursor>', 'Cursor da página anterior; ausente por padrão.');
    if (op === 'health') cmd.option('-r, --remote', 'Valida identidade na Meta; padrão: somente diagnóstico local.', false);
    const example = op;
    cmd.addHelpText('after', `\nUSE: ${titles[op]}\nNÃO USE: recursos de outra conta ou ações de escrita.\nEXAMPLES:\n  ravi ${APP_ID} ${example} --json\n  ravi ${APP_ID} ${example} --help\nON ERROR: AUTH_* → revisar conexão; BROKER_ADAPTER_UNAVAILABLE → integrar adaptador.\nFORMATO: ID numérico; datas ISO 8601 UTC; métricas ausentes=null. Listas cobrem uma página, com nextCursor/nextCommand.\nOUTPUT: envelope result.v1; exit 0/1/2/3.\nFONTES: docs/SPEC.md; src/contract.ts.\n`);
    cmd.action(async (...values: any[]) => {
      operation = op;
      const command = values.at(-1) as Command;
      const opts = command.opts();
      const input: Invocation = { operation: op,
        ...(opts.limit !== undefined ? { limit: Number(opts.limit) } : {}), ...(opts.after !== undefined ? { after: opts.after } : {}), ...(op === 'health' ? { remote: opts.remote } : {}) };
      validateInvocation(input);
      const result: Json = op === 'health' && !input.remote ? { data: await broker.health(), provenance: { provider: 'ravi', scope: 'connection_metadata_only', collectedAt: new Date().toISOString() } } : await broker.execute(input);
      const envelope = { schema: 'instagram-prisma/result.v1', success: true, app: APP_ID, op, account: USERNAME, ...result };
      output(opts.json ? JSON.stringify(envelope, null, 2) : `${titles[op]}\n${JSON.stringify(result.data, null, 2)}`);
    });
  }
  const group = program.command('campaign').description('Publica e processa somente a campanha Prisma aprovada em 10/12/2026.');
  for (const action of ['status', 'publish', 'run', 'pause', 'resume', 'recover-reply'] as const) {
    const cmd = group.command(action).description({ status: 'Estado local, sem rede ou segredo.', publish: 'Cria uma única publicação aprovada.', run: 'Lê uma página e processa até cinco comentários.', pause: 'Pausa envios futuros.', resume: 'Retoma campanha conciliada sem enviar mensagens nesta chamada.', 'recover-reply': 'Conclui só a resposta após DM confirmada pelo operador.' }[action]).option('-j, --json', 'Envelope JSON.');
    if (action === 'publish') cmd.requiredOption('--image-url <url>', 'URL HTTPS JPEG pública da arte aprovada, sem query.');
    if (action === 'resume') cmd.requiredOption('--media-id <id>', 'ID da publicação autorizada.');
    if (action === 'resume' || action === 'publish' || action === 'run' || action === 'recover-reply') cmd.option('--execute', 'Executa efeitos externos; padrão é dry-run sem rede.', false);
    if (action === 'recover-reply') cmd.requiredOption('--comment-id <id>', 'Comentário com DM entregue.').requiredOption('--receipt-sha256 <sha256>', 'Hash do recibo de confirmação do operador.').requiredOption('--dm-delivered', 'Atesta que o operador confirmou a entrega da DM.');
    cmd.addHelpText('after', `\nUSE: campanha Prisma aprovada. NÃO USE: outras campanhas ou DM livre.\nREGRAS HARD: resume exige publicação correspondente, sem locks ou envios incertos, preserva cursor e histórico e não agenda cron; textos fixos; uma publicação; DM confirmada antes da resposta; resultado incerto bloqueia retry.\nHITL: publicar/enviar exige autorização e --execute.\nLIFECYCLE: prepared → container_ready → published; inflight/uncertain exige conciliação.\nEXAMPLES:\n  ravi instagram-prisma campaign status --json\n  ravi instagram-prisma campaign run --json\nON ERROR: CAMPAIGN_SCOPES_REQUIRED → operador revisa conexão; RECONCILIATION_REQUIRED → verificar efeitos reais antes de nova escrita.\nOUTPUT: JSON; exit 0 sucesso, 1 erro, 2 uso, 3 dry-run/bloqueio.\nFONTES: docs/CAMPAIGN.md; Meta Platform, consulta 10/12/2026.\n`);
    cmd.action(async (...values: any[]) => {
      operation = `campaign.${action}`;
      const opts = (values.at(-1) as Command).opts();
      const input: CampaignInput = { action, ...(action === 'resume' ? { mediaId: opts.mediaId } : {}), ...(opts.imageUrl ? { imageUrl: opts.imageUrl } : {}), ...(action === 'recover-reply' ? { commentId: opts.commentId, receiptSha256: opts.receiptSha256, dmDelivered: opts.dmDelivered } : {}) };
      const result = await campaign.call(input, opts.execute === true);
      output(JSON.stringify(result));
      if (result.status === 'planned') planned = true;
    });
  }
  try { await program.parseAsync(args, { from: 'user' }); return planned ? 3 : 0; }
  catch (error) {
    if (error instanceof CommanderError && error.code === 'commander.helpDisplayed') return 0;
    const result = error instanceof CommanderError ? new AppError('INVALID_ARGUMENT', 'Argumentos inválidos. Consulte o help da operação.', false, 2) : error;
    output(JSON.stringify(failure(result, operation), null, 2));
    return result instanceof AppError ? result.exitCode : 1;
  }
}
