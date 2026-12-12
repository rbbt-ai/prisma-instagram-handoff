import { Command, CommanderError } from 'commander';
import { APP_ID, USERNAME, AppError, OPERATIONS, failure, validateInvocation, type Invocation, type Json, type Operation } from './contract.ts';
import type { BrokerClient } from './ravi-port.ts';
import { runRavi } from './ravi-port.ts';
import { ORGANIC_OPERATIONS, sampleOptions, searchMedia, topMedia, formatSummary } from './organic.ts';
import { HistoryStore, captureHistory, compareHistory } from './history.ts';
import { rankInsights, compareFormats, consolidatedOverview, reportOptions } from './reporting.ts';
import { accountEngagement, hashtagInsights, DERIVED_ANALYSIS_OPERATIONS } from './analysis.ts';

export type CliServices = { history: HistoryStore; authorizeHistoryWrite: () => Promise<void> };
async function authorizeHistoryWrite(): Promise<void> {
  const result = await runRavi(['context', 'check', 'mutate', 'instagram-thiago-v2', 'history', '--json']);
  let allowed = false;
  try { allowed = result.exitCode === 0 && JSON.parse(result.stdout).allowed === true; } catch {}
  if (!allowed) throw new AppError('PERMISSION_DENIED', 'O contexto não permite gravar o histórico deste app.', false, 3);
}

const titles: Record<Operation, string> = {
  health: 'Inspeciona conexão local; --remote verifica a conta na Meta.', profile: 'Lê perfil e contadores atuais.', feed: 'Lista uma página de publicações próprias.',
  'post.last': 'Lê a publicação mais recente.', 'post.comments': 'Lista comentários de uma publicação própria.', 'post.insights': 'Lê métricas do objeto de mídia, com ausências explícitas.', overview: 'Resume perfil e seis publicações recentes.',
  'stories.list': 'Lista uma página de Stories próprios disponíveis agora.', 'stories.insights': 'Consulta oito métricas de um Story próprio, com ausências explícitas.',
  'account.insights': 'Consulta nove totais da conta em um intervalo UTC.', 'audience.followers': 'Separa seguidores atuais e fluxos no intervalo.',
  'media.details': 'Lê detalhes de publicação própria e links de mídia.', 'media.children': 'Lista uma página de filhos de um carrossel próprio.',
  'audience.insights': 'Consulta uma dimensão demográfica de seguidores ou público engajado.', 'media.recent': 'Filtra uma página de posts próprios pela data de publicação.', 'analytics.recent': 'Analisa até quatro posts próprios da janela com três insights por objeto.'
};
export async function runCli(args: string[], broker: BrokerClient, output = (text: string) => console.log(text), services: CliServices = { history: new HistoryStore(), authorizeHistoryWrite }): Promise<number> {
  let operation: string = 'unknown';
  const program = new Command().name(APP_ID).description('Instagram de @thiago_freire · somente leitura · saída com procedência.').exitOverride();
  program.configureOutput({ writeOut: output, writeErr: () => {}, outputError: () => {} });
  program.addHelpText('after', '\nUSE: perfil, publicações, comentários e métricas da conta autorizada.\nNÃO USE: outras contas, publicação, Direct ou anúncios.\nEXAMPLES:\n  ravi instagram-thiago-v2 profile --json\n  ravi instagram-thiago-v2 feed --limit 5 --json\nON ERROR: health mostra conexão e dependência de integração; falha de autorização não deve ser contornada.\nFONTES: contrato apps/builder e docs/implementation.json, revisão 2026-10-13.\nJSON: {schema,success,app,op,account,data,provenance}; exit 0 sucesso, 1 execução, 2 uso, 3 bloqueio de política.');
  const post = program.command('post').description('Operações em publicação própria.');
  const stories = program.command('stories').description('Stories próprios disponíveis na API e suas métricas.');
  const media = program.command('media').description('Busca e detalhes de publicações próprias.');
  const account = program.command('account').description('Métricas da conta por intervalo UTC.');
  const audience = program.command('audience').description('Seguidores atuais e fluxos por intervalo.');
  const analytics = program.command('analytics').description('Análises com amostra, período e fórmulas explícitos.');
  const groups: Record<string, Command> = { post, stories, media, account, audience, analytics };
  for (const op of OPERATIONS) {
    const [group, child] = op.split('.');
    const cmd = child ? groups[group!]!.command(child) : program.command(op);
    const needsPost = ['post.comments', 'post.insights', 'media.details', 'media.children'].includes(op);
    const needsRange = ['account.insights', 'audience.followers', 'media.recent', 'analytics.recent'].includes(op);
    cmd.description(titles[op]).option('-j, --json', 'Retorna um único envelope JSON (padrão: saída humana).');
    if (needsPost) cmd.argument('<post-id>', 'ID numérico de publicação própria.');
    if (needsRange) cmd.requiredOption('--since <date>', 'Data UTC YYYY-MM-DD; início nos últimos 90 dias.').requiredOption('--until <date>', 'Data UTC YYYY-MM-DD; posterior ao início, janela até 30 dias, até hoje.');
    if (op === 'stories.insights') cmd.argument('<story-id>', 'ID numérico retornado por stories list; somente Story próprio.');
    if (['feed', 'post.comments', 'stories.list', 'media.children', 'media.recent', 'analytics.recent'].includes(op)) cmd.option('-l, --limit <integer>', op === 'analytics.recent' ? 'Posts examinados nesta página: 1 a 4.' : 'Máximo de itens; inteiro de 1 a 50.', op === 'feed' ? '12' : op === 'analytics.recent' ? '3' : '25').option('-a, --after <cursor>', 'Cursor da página anterior; ausente por padrão.');
    if (op === 'audience.insights') cmd.option('--audience <kind>', 'followers ou engaged; somente dados agregados.', 'followers').option('--breakdown <dimension>', 'country, city, age ou gender.', 'country').option('--timeframe <window>', 'this_month ou this_week; sem since/until.', 'this_month');
    if (op === 'health') cmd.option('-r, --remote', 'Valida identidade na Meta; padrão: somente diagnóstico local.', false);
    if (op === 'media.children') cmd.addHelpText('after', '\nCARROSSEL: saída limitada sem descartar excedentes; use somente nextCursor. A continuação pode reler a mesma página para conferir estabilidade. CHILDREN_CURSOR_STALE exige reiniciar sem --after. No máximo 50 filhos recebidos por chamada; links temporários não são persistidos.\nFONTES: docs/carousel-pagination-20261130.md.');
    const example = `${op.replace('.', ' ')}${needsPost || op === 'stories.insights' ? ' 18438382033187041' : needsRange ? ' --since 2026-11-01 --until 2026-11-08' : ''}`;
    cmd.addHelpText('after', `\nUSE: ${titles[op]}\nNÃO USE: recursos de outra conta ou ações de escrita.\nEXAMPLES:\n  ravi ${APP_ID} ${example} --json\n  ravi ${APP_ID} ${example} --help\nON ERROR: AUTH_* → revisar conexão; MEDIA_NOT_OWNED → usar post próprio; BROKER_ADAPTER_UNAVAILABLE → integrar adaptador.\nFORMATO: ID numérico; datas ISO 8601 UTC; métricas ausentes=null. Listas cobrem uma página, com nextCursor/nextCommand.\nOUTPUT: envelope result.v1; exit 0/1/2/3.\nFONTES: docs/implementation.json; src/contract.ts.\n`);
    if (op.startsWith('stories.')) cmd.addHelpText('after', '\nLIMITES: Stories disponíveis no momento da coleta; uma página de até 50. Lista vazia é válida. Não recupera arquivo histórico ou espectadores individuais, não salva mídia e não publica.\nMÉTRICAS: views, reach, replies, shares, total_interactions, follows, profile_visits, navigation (total, sem decomposição). Sem somar alcance como pessoas únicas.\nON ERROR: STORY_UNAVAILABLE → listar Stories atuais; BROKER_OPERATION_UNAVAILABLE → ativar expansão do broker; UNSUPPORTED_MEDIA_TYPE → usar Story, ou post insights para feed.\nFONTES: docs/stories-20261029.md; SDK oficial Meta 22.0.5, conferido em 29/10/2026.\n');
    if (needsRange || op.startsWith('media.')) cmd.addHelpText('after', '\nLIMITES: conta fixa; janela UTC explícita; métricas de conta podem incluir anúncios. Seguidores atuais não são estoque histórico; categorias de fluxo preservadas, saldo não calculado. Não soma alcance nem contadores de filhos. Links podem expirar ou estar ausentes.\nON ERROR: BROKER_OPERATION_UNAVAILABLE → ativar expansão compatível; INVALID_ARGUMENT → conferir datas/ID/limite.\nFONTES: docs/organic-20261124.md; referências oficiais Meta conferidas em 24/11/2026.\n');
    if (['audience.insights', 'media.recent', 'analytics.recent'].includes(op)) cmd.addHelpText('after', '\nLIMITES: demografia é subconjunto agregado, até 45 categorias, sem percentuais de toda a audiência. Em recent, a janela filtra data de publicação; insights são acumulados do objeto. analytics recent examina no máximo 4 posts por página; páginas filtradas podem ficar vazias e ainda ter nextCursor.\nFONTES: docs/audience-20261124.md.\n');
    cmd.action(async (...values: any[]) => {
      operation = op;
      const command = values.at(-1) as Command;
      const opts = command.opts();
      const input: Invocation = { operation: op, ...(op === 'audience.insights' ? { audience: opts.audience, breakdown: opts.breakdown, timeframe: opts.timeframe } : {}), ...(needsPost ? { postId: values[0] } : {}),
        ...(needsRange ? { since: opts.since, until: opts.until } : {}),
        ...(op === 'stories.insights' ? { storyId: values[0] } : {}),
        ...(opts.limit !== undefined ? { limit: Number(opts.limit) } : {}), ...(opts.after !== undefined ? { after: opts.after } : {}), ...(op === 'health' ? { remote: opts.remote } : {}) };
      validateInvocation(input);
      const result: Json = op === 'health' && !input.remote ? { data: await broker.health(), provenance: { provider: 'ravi', scope: 'connection_metadata_only', collectedAt: new Date().toISOString() } } : await broker.execute(input);
      const envelope = { schema: 'instagram-thiago-v2/result.v1', success: true, app: APP_ID, op, account: USERNAME, ...result };
      output(opts.json ? JSON.stringify(envelope, null, 2) : `${titles[op]}\n${JSON.stringify(result.data, null, 2)}`);
    });
  }
  const history = program.command('history').description('Snapshots locais de contadores; histórico inicia na primeira coleta.');
  const configs = [
    { op: 'media.search', parent: media, command: 'search <query>', title: 'Busca literal em legendas ou hashtags próprias de uma página.', example: 'media search café --mode caption --limit 20' },
    { op: 'analytics.top', parent: analytics, command: 'top', title: 'Ordena a página por contadores ou insights com período explícito.', example: 'analytics top --metric likes_comments --limit 20' },
    { op: 'analytics.formats', parent: analytics, command: 'formats', title: 'Compara formatos por contadores ou insights com período explícito.', example: 'analytics formats --limit 20' },
    { op: 'history.capture', parent: history, command: 'capture', title: 'Grava snapshot local de contadores, sem legendas ou comentários.', example: 'history capture --key coleta-20261029 --limit 20 --execute' },
    { op: 'history.list', parent: history, command: 'list', title: 'Lista snapshots locais com paginação.', example: 'history list --limit 20 --offset 0' },
    { op: 'history.compare', parent: history, command: 'compare <from> <to>', title: 'Compara contadores em duas coletas existentes.', example: 'history compare snapshot_0123456789abcdef01234567 snapshot_123456789abcdef012345678' },
  ];
  for (const config of configs) {
    const cmd = config.parent.command(config.command).description(config.title).option('-j, --json', 'Envelope JSON estável.');
    if (['analytics.top', 'analytics.formats'].includes(config.op)) cmd.option('-l, --limit <integer>', 'Sem datas: 1–50, padrão 20. Com datas: 1–4, padrão 3.').option('--since <date>', 'Início UTC YYYY-MM-DD, exige --until; janela até 30 dias nos últimos 90.').option('--until <date>', 'Fim UTC YYYY-MM-DD, posterior ao início e até hoje.');
    else if (config.op !== 'history.compare') cmd.option('-l, --limit <integer>', 'Tamanho da página/amostra: 1 a 50.', '20');
    if (['media.search', 'analytics.top', 'analytics.formats'].includes(config.op)) cmd.option('-a, --after <cursor>', 'Cursor de feed; padrão: primeira página.');
    if (config.op === 'media.search') cmd.option('-m, --mode <mode>', 'caption ou hashtag; pesquisa somente na página própria.', 'caption');
    if (config.op === 'analytics.top') cmd.option('-m, --metric <metric>', 'likes, comments, likes_comments; com datas também views, reach, total_interactions. Ausentes ao fim.', 'likes_comments');
    if (config.op === 'history.capture') cmd.requiredOption('-k, --key <key>', 'Chave de idempotência: 1 a 100 letras, números, _ ou -.');
    if (config.op === 'history.list') cmd.option('-o, --offset <integer>', 'Posição inicial: 0 a 1000000.', '0');
    cmd.addHelpText('after', `\nUSE: ${config.title}\nNÃO USE: inferir toda a conta a partir de uma página, alcance único, taxa de engajamento ou dados anteriores à primeira coleta.\nEXAMPLES:\n  ravi ${APP_ID} ${config.example} --json\n  ravi ${APP_ID} ${config.op.replace('.', ' ')} --help\nON ERROR: AUTH_UNAVAILABLE → conferir leitura da credencial no broker; IDEMPOTENCY_CONFLICT → manter a entrada da chave ou usar outra; SNAPSHOT_NOT_FOUND → history list.\nFORMATO: result.v1; datas ISO UTC; ausente=null; amostra limitada e procedência explícita.\nOUTPUT: {schema,success,app,op,account,data,provenance}; exit 0 sucesso, 1 execução, 2 uso, 3 política.\nFONTES: docs/expansion-20261029.md; src/organic.ts; src/history.ts.\n`);
    if (['analytics.top', 'analytics.formats'].includes(config.op)) cmd.addHelpText('after', '\nMODO COM PERÍODO: --since e --until juntos ativam insights, máximo 4 posts examinados por página, padrão 3. A janela filtra publicação; métricas lifetime. Zero é diferente de ausência. Paginação avança mesmo em página filtrada vazia. Sem controle de idade ou inferência causal.\nEXAMPLES:\n  ravi instagram-thiago-v2 analytics top --metric reach --since 2026-11-01 --until 2026-11-08 --limit 3 --json\n  ravi instagram-thiago-v2 analytics formats --since 2026-11-01 --until 2026-11-08 --json\nFONTES: docs/reporting-20261126.md.\n');
    cmd.action(async (...values: any[]) => {
      operation = config.op;
      const opts = (values.at(-1) as Command).opts();
      let result: Json;
      if (config.op === 'history.list') {
        await broker.health();
        result = { data: services.history.list(Number(opts.limit), Number(opts.offset)), provenance: { provider: 'local_history', account: USERNAME, collectedAt: new Date().toISOString() } };
      } else if (config.op === 'history.compare') {
        await broker.health();
        result = compareHistory(services.history, values[0], values[1]);
      } else {
        const ranged = opts.since !== undefined || opts.until !== undefined;
        const options = sampleOptions(opts.limit ?? (ranged ? 3 : 20), opts.after);
        if (config.op === 'history.capture') {
          await services.authorizeHistoryWrite();
          result = await captureHistory(broker, services.history, opts.key, options);
        } else if (config.op === 'media.search') result = await searchMedia(broker, options, values[0], opts.mode);
        else if (config.op === 'analytics.top') result = ranged ? await rankInsights(broker, reportOptions(opts.since, opts.until, options.limit, options.after), opts.metric) : await topMedia(broker, options, opts.metric);
        else result = ranged ? await compareFormats(broker, reportOptions(opts.since, opts.until, options.limit, options.after)) : await formatSummary(broker, options);
      }
      const envelope = { schema: 'instagram-thiago-v2/result.v1', success: true, app: APP_ID, op: config.op, account: USERNAME, ...result };
      output(opts.json ? JSON.stringify(envelope, null, 2) : `${config.title}\n${JSON.stringify(result.data, null, 2)}`);
    });
  }
  for (const op of DERIVED_ANALYSIS_OPERATIONS) {
    const hashtags = op === 'analytics.hashtags';
    const cmd = analytics.command(op.split('.')[1]!).description(hashtags ? 'Agrupa hashtags próprias e métricas da amostra de até quatro posts.' : 'Totais da conta e razões explícitas na mesma janela.')
      .requiredOption('--since <date>', 'YYYY-MM-DD UTC; início nos últimos 90 dias.')
      .requiredOption('--until <date>', 'YYYY-MM-DD UTC; fim posterior ao início, até 30 dias, até hoje.')
      .option('-j, --json', 'Envelope result.v1.');
    if (hashtags) cmd.option('-l, --limit <integer>', 'Posts examinados por página: 1 a 4.', '3').option('-a, --after <cursor>', 'Cursor da página anterior.');
    cmd.addHelpText('after', `\nUSE: ${hashtags ? 'Descrever hashtags na amostra própria.' : 'Comparar totais e razões da janela da conta.'}\nNÃO USE: inferir causalidade, toda a audiência ou uma taxa oficial da Meta.\nEXAMPLES:\n  ravi instagram-thiago-v2 ${op.replace('.', ' ')} --since 2026-11-01 --until 2026-11-08 --json\n  ravi instagram-thiago-v2 ${op.replace('.', ' ')} --help\nLIMITES: hashtags usam insights acumulados por post; intervalo filtra publicação. Grupos se sobrepõem; soma de alcance por posts não é audiência única. Engagement usa métricas da conta, que podem incluir anúncios; divisor zero/ausente => null.\nON ERROR: INVALID_ARGUMENT → datas/limites; AUTH_* → conexão; BROKER_OPERATION_UNAVAILABLE → combinar ativação. Não contornar erros.\nOUTPUT: result.v1 com data/provenance; exit 0/1/2/3.\nFONTES: docs/audience-20261124.md; src/analysis.ts.\n`);
    cmd.action(async (opts: any) => {
      operation = op;
      const result = hashtags ? await hashtagInsights(broker, opts.since, opts.until, Number(opts.limit), opts.after) : await accountEngagement(broker, opts.since, opts.until);
      const envelope = { schema: 'instagram-thiago-v2/result.v1', success: true, app: APP_ID, op, account: USERNAME, ...result };
      output(opts.json ? JSON.stringify(envelope, null, 2) : JSON.stringify(result.data, null, 2));
    });
  }
  analytics.command('overview').description('Reúne conta, audiência e conteúdo com períodos separados.')
    .requiredOption('--since <date>', 'YYYY-MM-DD UTC; início nos últimos 90 dias.')
    .requiredOption('--until <date>', 'Fim UTC posterior ao início; janela até 30 dias, até hoje.')
    .option('-l, --limit <integer>', 'Posts examinados por página: 1 a 4.', '3')
    .option('-a, --after <cursor>', 'Cursor somente da amostra de posts.')
    .option('--audience <kind>', 'followers ou engaged.', 'followers')
    .option('--breakdown <dimension>', 'country, city, age ou gender.', 'country')
    .option('--timeframe <window>', 'this_month ou this_week segundo a origem; independente de since/until.', 'this_month')
    .option('-j, --json', 'Envelope result.v1 com procedência por componente.')
    .addHelpText('after', '\nUSE: reunir indicadores da conta, demografia e amostra de conteúdo.\nNÃO USE: somar blocos, afirmar audiência única da soma de posts ou cobertura total. Para resumo simples: overview.\nEXAMPLES:\n  ravi instagram-thiago-v2 analytics overview --since 2026-11-01 --until 2026-11-08 --json\n  ravi instagram-thiago-v2 analytics overview --since 2026-11-01 --until 2026-11-08 --audience engaged --breakdown age --limit 2 --json\nLIMITES: três consultas independentes em paralelo; até 60 GET somando seus orçamentos. Coleta não atômica, timestamps por bloco; erro de qualquer consulta aborta. Ausência de métrica é parcial. Cursor avança posts e nova consulta atualiza todos os blocos. Conta: totais da janela; demografia: timeframe próprio; posts: lifetime filtrado por publicação. Sem somar alcance como pessoas únicas.\nON ERROR: INVALID_ARGUMENT → datas/limites; AUTH_* → conexão; BROKER_OPERATION_UNAVAILABLE → combinar ativação. Nenhum fallback de credencial.\nOUTPUT: result.v1, data.account/audience/content e provenance.components; exit 0/1/2/3.\nFONTES: docs/reporting-20261126.md; src/reporting.ts.\n')
    .action(async (opts: any) => {
      operation = 'analytics.overview';
      const result = await consolidatedOverview(broker, { ...reportOptions(opts.since, opts.until, opts.limit, opts.after), audience:opts.audience, breakdown:opts.breakdown, timeframe:opts.timeframe });
      const envelope = { schema:'instagram-thiago-v2/result.v1',success:true,app:APP_ID,op:operation,account:USERNAME,...result };
      output(opts.json ? JSON.stringify(envelope,null,2) : JSON.stringify(result.data,null,2));
    });
  try { await program.parseAsync(args, { from: 'user' }); return 0; }
  catch (error) {
    if (error instanceof CommanderError && error.code === 'commander.helpDisplayed') return 0;
    const result = error instanceof CommanderError ? new AppError('INVALID_ARGUMENT', 'Argumentos inválidos. Consulte o help da operação.', false, 2) : error;
    const envelope = failure(result, operation);
    if (([...ORGANIC_OPERATIONS, ...DERIVED_ANALYSIS_OPERATIONS, 'analytics.overview'] as readonly string[]).includes(operation)) envelope.op = operation;
    output(JSON.stringify(envelope, null, 2));
    return result instanceof AppError ? result.exitCode : 1;
  }
}
