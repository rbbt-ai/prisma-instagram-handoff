import { ACCOUNT_ID, API_VERSION, USERNAME, AppError, validateInvocation, insightRange, invalid, type Json } from './contract.ts';
import type { BrokerClient } from './ravi-port.ts';
import { accountEngagement } from './analysis.ts';

export const RANK_METRICS = ['likes', 'comments', 'likes_comments', 'views', 'reach', 'total_interactions'] as const;
export type ReportOptions = { since: string; until: string; limit: number; after?: string };
export type OverviewOptions = ReportOptions & { audience?: string; breakdown?: string; timeframe?: string };
const metrics = ['views', 'reach', 'total_interactions'];
const bad = (): never => { throw new AppError('PROVIDER_RESPONSE_INVALID', 'Dados incompatíveis com o relatório solicitado.'); };
const count = (n: unknown): n is number => typeof n === 'number' && Number.isFinite(n) && n >= 0;
const cursor = (s: unknown): s is string => typeof s === 'string' && /^[A-Za-z0-9_=+\/-]{1,2048}$/.test(s);
export function reportOptions(since: string, until: string, limit: unknown = 3, after?: string): ReportOptions {
  const options = { since, until, limit: Number(limit), ...(after === undefined ? {} : { after }) };
  validateInvocation({ operation: 'analytics.recent', ...options });
  return options;
}
function source(p: Json, period: string): void {
  const start = Date.parse(p?.collectionStartedAt), end = Date.parse(p?.collectedAt);
  if (!p || !['meta', 'fixture'].includes(p.provider) || p.account !== USERNAME || p.accountId !== ACCOUNT_ID || p.apiVersion !== API_VERSION || p.period !== period || !Number.isFinite(start) || !Number.isFinite(end) || end < start || !Number.isInteger(p.requests) || p.requests < 1 || p.requests > 20) bad();
}
export function checkedRecent(result: Json, options: ReportOptions): Json {
  source(result?.provenance, 'media_lifetime_for_publication_window');
  const d = result.data, c = d?.coverage, p = d?.pagination, range = insightRange(options.since, options.until);
  if (d?.range?.since !== options.since || d.range.until !== options.until || d.range.timezone !== 'UTC' || d.metricPeriod !== 'provider_media_lifetime' || d.rangeFilters !== 'publication_timestamp_only' || !Array.isArray(d.items) || d.items.length > options.limit) bad();
  if (!c || c.scope !== 'returned_feed_page' || c.representsWholeAccount !== false || c.representsWholeWindow !== false || ![c.scanned,c.matched,c.unclassified,c.outsideWindow].every(n => Number.isInteger(n) && n >= 0) || c.scanned > options.limit || c.matched !== d.items.length || c.matched + c.unclassified + c.outsideWindow !== c.scanned || !p || typeof p.hasMore !== 'boolean' || p.hasMore !== c.hasMore || (p.hasMore && !cursor(p.nextCursor))) bad();
  const seen = new Set<string>();
  const items = d.items.map((post: Json) => {
    const time = Date.parse(post?.publishedAt);
    if (!post || typeof post.id !== 'string' || !/^\d{8,30}$/.test(post.id) || seen.has(post.id) || !['IMAGE','CAROUSEL_ALBUM','VIDEO'].includes(post.type) || post.productType === 'STORY' || !Number.isFinite(time) || time < range.sinceUnix * 1000 || time > range.untilUnix * 1000) bad();
    seen.add(post.id);
    if (![post.likes,post.comments].every(v => v === null || count(v)) || post.insights?.postId !== post.id || !Array.isArray(post.insights.metrics) || post.insights.metrics.length !== 3) bad();
    const values: Json = {}, names = new Set<string>();
    for (const m of post.insights.metrics) {
      if (!m || !metrics.includes(m.name) || names.has(m.name) || !['available','unavailable'].includes(m.status) || (m.status === 'available' ? !count(m.value) || m.period !== 'lifetime' : m.value !== null)) bad();
      names.add(m.name); values[m.name] = m.value;
    }
    const sum = post.likes === null || post.comments === null ? null : post.likes + post.comments;
    if (sum !== null && !count(sum)) bad();
    return { id: post.id, type: post.type, productType: post.productType, publishedAt: post.publishedAt, values: { ...values, likes: post.likes, comments: post.comments, likes_comments: sum } };
  });
  return { range: d.range, items, coverage: { ...c, sampled: items.length }, pagination: { limit: options.limit, returned: items.length, hasMore: p.hasMore, nextCursor: p.hasMore ? p.nextCursor : null }, partial: c.unclassified > 0 || items.some((p: Json) => metrics.some(m => p.values[m] === null)), metricPeriod: d.metricPeriod, rangeFilters: d.rangeFilters };
}
const quote = (s: string) => `'${s}'`; // Caller validates the opaque cursor before constructing commands.
function page(data: Json, options: ReportOptions, command: string): Json {
  return { ...data.pagination, nextCommand: data.pagination.hasMore ? `${command} --since ${options.since} --until ${options.until} --limit ${options.limit} --after ${quote(data.pagination.nextCursor)} --json` : null };
}
function ranked(data: Json, metric: string): Json {
  const rows = data.items.map((p: Json, index: number) => ({ id: p.id, type: p.type, productType: p.productType, publishedAt: p.publishedAt, score: p.values[metric], index }));
  rows.sort((a: Json,b: Json) => a.score === null ? b.score === null ? a.index-b.index : 1 : b.score === null ? -1 : b.score-a.score || a.index-b.index);
  return { metric, items: rows.map(({ index, ...p }: Json) => p), unavailable: rows.filter((p: Json) => p.score === null).length };
}
function aggregate(values: (number|null)[]): Json {
  const known = values.filter((v): v is number => v !== null), sum = known.reduce((a,b) => a+b,0);
  if (!Number.isFinite(sum)) bad();
  return { knownSum: known.length ? sum : null, knownMean: known.length ? sum/known.length : null, availablePosts: known.length, unavailablePosts: values.length-known.length };
}
function formats(data: Json): Json {
  const groups = new Map<string, Json[]>();
  for (const p of data.items) { const type = p.type === 'VIDEO' && p.productType === 'REELS' ? 'REELS' : p.type; groups.set(type,[...(groups.get(type) ?? []),p]); }
  return { items: [...groups].map(([type, posts]) => ({ type, posts: posts.length, views: aggregate(posts.map(p => p.values.views)), totalInteractions: aggregate(posts.map(p => p.values.total_interactions)), sumOfPostReach: { ...aggregate(posts.map(p => p.values.reach)), uniqueAudience: false }, smallSample: posts.length < 5 })) };
}
function summary(data: Json): Json { return { mode: 'insights', range: data.range, coverage: data.coverage, metricPeriod: data.metricPeriod, rangeFilters: data.rangeFilters, partial: data.partial, smallSample: data.items.length < 5, interpretation: 'Amostra da página, sem extrapolação ou causalidade. Janela filtra publicação; métricas acumuladas na coleta. Idades dos posts diferem; soma de alcance dos posts não é audiência única.' }; }
export async function rankInsights(broker: BrokerClient, options: ReportOptions, metric: string): Promise<Json> {
  validateInvocation({ operation: 'analytics.recent', ...options });
  if (!(RANK_METRICS as readonly string[]).includes(metric)) invalid('Use likes, comments, likes_comments, views, reach ou total_interactions.');
  const r = await broker.execute({ operation: 'analytics.recent', ...options }), d = checkedRecent(r, options), ranking = ranked(d,metric);
  return { data: { ...summary(d), ...ranking, partial: d.partial || ranking.unavailable > 0, pagination: page(d,options,`ravi instagram-thiago-v2 analytics top --metric ${metric}`) }, provenance: { ...r.provenance, derived: true, calculation: 'sample_insight_ranking', scope: 'returned_feed_page' } };
}
export async function compareFormats(broker: BrokerClient, options: ReportOptions): Promise<Json> {
  validateInvocation({ operation: 'analytics.recent', ...options });
  const r = await broker.execute({ operation: 'analytics.recent', ...options }), d = checkedRecent(r,options);
  return { data: { ...summary(d), ...formats(d), pagination: page(d,options,'ravi instagram-thiago-v2 analytics formats') }, provenance: { ...r.provenance, derived: true, calculation: 'sample_format_insights', scope: 'returned_feed_page' } };
}
export async function consolidatedOverview(broker: BrokerClient, options: OverviewOptions): Promise<Json> {
  const { audience='followers',breakdown='country',timeframe='this_month',...window } = options;
  validateInvocation({ operation: 'analytics.recent', ...window });
  const demoInput = { operation: 'audience.insights' as const,audience,breakdown,timeframe }; validateInvocation(demoInput);
  // Independent reads have separate broker budgets. Wait for every read to settle;
  // never return a successful overview after a permission/auth/provider failure.
  const reads = await Promise.allSettled([accountEngagement(broker,window.since,window.until),broker.execute(demoInput),broker.execute({operation:'analytics.recent',...window})]);
  for (const r of reads) if (r.status === 'rejected') throw r.reason;
  const [account,demo,recent] = reads.map(r => (r as PromiseFulfilledResult<Json>).value) as [Json,Json,Json];
  source(account.provenance,'requested_range'); source(demo.provenance,'provider_demographic_timeframe');
  const a = demo.data;
  if (a?.audience !== audience || a.breakdown !== breakdown || a.timeframe !== timeframe || a.period !== 'lifetime' || a.metricType !== 'total_value' || !['available','unavailable'].includes(a.status) || !Array.isArray(a.items) || a.items.length > 45 || a.coverage?.representsWholeAudience !== false || a.coverage?.demographicSubsetOnly !== true || a.items.some((i: Json) => !i || typeof i.category !== 'string' || !i.category.trim() || !['available','unavailable'].includes(i.status) || (i.status === 'available' ? !Number.isInteger(i.value) || i.value < 0 : i.value !== null))) bad();
  const d = checkedRecent(recent,window), parts = { account:account.provenance,audience:demo.provenance,content:recent.provenance };
  const starts = Object.values(parts).map(p => Date.parse(p.collectionStartedAt)), ends = Object.values(parts).map(p => Date.parse(p.collectedAt));
  const synthetic = Object.values(parts).some(p => p.synthetic === true || p.provider === 'fixture');
  return { data: { account:account.data,audience:a,content:{...summary(d),ranking:ranked(d,'total_interactions'),formats:formats(d).items,pagination:page(d,window,`ravi instagram-thiago-v2 analytics overview --audience ${audience} --breakdown ${breakdown} --timeframe ${timeframe}`)},partial:account.data.partial || a.status !== 'available' || a.partial || a.items.some((i: Json) => i.status !== 'available') || d.partial,periodsCombined:false,atomicSnapshot:false,interpretation:'Conta: totais da janela. Audiência: timeframe demográfico próprio. Conteúdo: acumulados de posts publicados na janela. Não subtrair, somar ou dividir entre esses blocos. O cursor avança somente os posts; próxima consulta atualiza todos os blocos.' },provenance:{ provider:synthetic?'fixture':'meta',synthetic,account:USERNAME,accountId:ACCOUNT_ID,apiVersion:API_VERSION,collectionStartedAt:new Date(Math.min(...starts)).toISOString(),collectedAt:new Date(Math.max(...ends)).toISOString(),requests:Object.values(parts).reduce((sum,p)=>sum+p.requests,0),period:'component_specific',derived:true,calculation:'consolidated_account_audience_content',scope:'account_and_returned_feed_page',brokerReads:3,maxBrokerRequests:60,components:parts } };
}
