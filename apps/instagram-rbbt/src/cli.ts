import { Command, CommanderError } from 'commander';
import { APP_ID, USERNAME, AppError, OPERATIONS, failure, validateInvocation, type Invocation, type Json, type Operation } from './contract.ts';
import type { BrokerClient } from './ravi-port.ts';

const titles: Record<Operation, string> = {
  health: 'Inspeciona conexão local; --remote verifica a conta na Meta.', profile: 'Lê perfil e contadores atuais.', feed: 'Lista uma página de publicações próprias.',
  'post.last': 'Lê a publicação mais recente.', 'post.comments': 'Lista comentários de uma publicação própria.', 'post.insights': 'Lê métricas do objeto de mídia, com ausências explícitas.', overview: 'Resume perfil e seis publicações recentes.'
};
export async function runCli(args: string[], broker: BrokerClient, output = (text: string) => console.log(text)): Promise<number> {
  let operation: string = 'unknown';
  const program = new Command().name(APP_ID).description('Instagram de @rbbtlab · somente leitura · saída com procedência.').exitOverride();
  program.configureOutput({ writeOut: output, writeErr: () => {}, outputError: () => {} });
  program.addHelpText('after', '\nUSE: perfil, publicações, comentários e métricas da conta autorizada.\nNÃO USE: outras contas, publicação, Direct ou anúncios.\nEXAMPLES:\n  ravi instagram-rbbt profile --json\n  ravi instagram-rbbt feed --limit 5 --json\nON ERROR: health mostra conexão e dependência de integração; falha de autorização não deve ser contornada.\nFONTES: contrato apps/builder e docs/SPEC.md, revisão Rbbt 2026-12-02.\nJSON: {schema,success,app,op,account,data,provenance}; exit 0 sucesso, 1 execução, 2 uso, 3 bloqueio de política.');
  const post = program.command('post').description('Operações em publicação própria.');
  for (const op of OPERATIONS) {
    const cmd = op.startsWith('post.') ? post.command(op.slice(5)) : program.command(op);
    cmd.description(titles[op]).option('-j, --json', 'Retorna um único envelope JSON (padrão: saída humana).');
    if (['post.comments', 'post.insights'].includes(op)) cmd.argument('<post-id>', 'ID numérico de publicação própria.');
    if (['feed', 'post.comments'].includes(op)) cmd.option('-l, --limit <integer>', 'Máximo de itens; inteiro de 1 a 50.', op === 'feed' ? '12' : '25').option('-a, --after <cursor>', 'Cursor da página anterior; ausente por padrão.');
    if (op === 'health') cmd.option('-r, --remote', 'Valida identidade na Meta; padrão: somente diagnóstico local.', false);
    const example = op === 'post.comments' || op === 'post.insights' ? `${op.replace('.', ' ')} 18000000000000001` : op.replace('.', ' ');
    cmd.addHelpText('after', `\nUSE: ${titles[op]}\nNÃO USE: recursos de outra conta ou ações de escrita.\nEXAMPLES:\n  ravi ${APP_ID} ${example} --json\n  ravi ${APP_ID} ${example} --help\nON ERROR: AUTH_* → revisar conexão; MEDIA_NOT_OWNED → usar post próprio; BROKER_ADAPTER_UNAVAILABLE → integrar adaptador.\nFORMATO: ID numérico; datas ISO 8601 UTC; métricas ausentes=null. Listas cobrem uma página, com nextCursor/nextCommand.\nOUTPUT: envelope result.v1; exit 0/1/2/3.\nFONTES: docs/SPEC.md; src/contract.ts.\n`);
    cmd.action(async (...values: any[]) => {
      operation = op;
      const command = values.at(-1) as Command;
      const opts = command.opts();
      const input: Invocation = { operation: op, ...(['post.comments', 'post.insights'].includes(op) ? { postId: values[0] } : {}),
        ...(opts.limit !== undefined ? { limit: Number(opts.limit) } : {}), ...(opts.after !== undefined ? { after: opts.after } : {}), ...(op === 'health' ? { remote: opts.remote } : {}) };
      validateInvocation(input);
      const result: Json = op === 'health' && !input.remote ? { data: await broker.health(), provenance: { provider: 'ravi', scope: 'connection_metadata_only', collectedAt: new Date().toISOString() } } : await broker.execute(input);
      const envelope = { schema: 'instagram-rbbt/result.v1', success: true, app: APP_ID, op, account: USERNAME, ...result };
      output(opts.json ? JSON.stringify(envelope, null, 2) : `${titles[op]}\n${JSON.stringify(result.data, null, 2)}`);
    });
  }
  try { await program.parseAsync(args, { from: 'user' }); return 0; }
  catch (error) {
    if (error instanceof CommanderError && error.code === 'commander.helpDisplayed') return 0;
    const result = error instanceof CommanderError ? new AppError('INVALID_ARGUMENT', 'Argumentos inválidos. Consulte o help da operação.', false, 2) : error;
    output(JSON.stringify(failure(result, operation), null, 2));
    return result instanceof AppError ? result.exitCode : 1;
  }
}
