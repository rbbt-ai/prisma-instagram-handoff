import { AppError, validateInvocation, type Json, type Invocation } from './contract.ts';
import type { BrokerClient } from './ravi-port.ts';

export const DERIVED_ANALYSIS_OPERATIONS = ['analytics.engagement', 'analytics.hashtags'] as const;
const accountMetrics = ['views', 'reach', 'accounts_engaged', 'total_interactions', 'likes', 'comments', 'shares', 'saves', 'replies'];
const recentMetrics = ['views', 'reach', 'total_interactions'];
function invalidResult(): never { throw new AppError('PROVIDER_RESPONSE_INVALID', 'Resposta incompatível com a análise solicitada.'); }
function checkedMetrics(value: unknown, names: readonly string[]): Map<string, Json> {
  if (!Array.isArray(value) || value.length !== names.length) invalidResult();
  const map = new Map<string, Json>();
  for (const m of value as Json[]) {
    if (!m || !names.includes(m.name) || map.has(m.name) || !['available', 'unavailable'].includes(m.status)) invalidResult();
    if (m.status === 'available' ? typeof m.value !== 'number' || !Number.isFinite(m.value) || m.value < 0 : m.value !== null) invalidResult();
    map.set(m.name, m);
  }
  return map;
}
function ratio(metrics: Map<string, Json>, numerator: string, denominator: string): Json {
  const n = metrics.get(numerator)!.value, d = metrics.get(denominator)!.value;
  const reason = n === null || d === null ? 'source_metric_unavailable' : d === 0 ? 'zero_denominator' : !Number.isFinite(n / d) ? 'non_finite_result' : null;
  return { value: reason ? null : n / d, status: reason ? 'unavailable' : 'available', reason, numerator: { metric: numerator, value: n }, denominator: { metric: denominator, value: d }, formula: `${numerator} / ${denominator}`, unit: 'ratio', officialMetaMetric: false };
}
export async function accountEngagement(broker: BrokerClient, since: string, until: string): Promise<Json> {
  const input: Invocation = { operation: 'account.insights', since, until };
  validateInvocation(input);
  const result = await broker.execute(input), data = result.data;
  if (!result.provenance || data?.range?.since !== since || data?.range?.until !== until || data.range.timezone !== 'UTC' || data.aggregation !== 'account_total_value') invalidResult();
  const metrics = checkedMetrics(data.metrics, accountMetrics);
  if ([...metrics.values()].some(m => m.period !== 'day' || m.metricType !== 'total_value')) invalidResult();
  const ratios = { interactionsPerReachedAccount: ratio(metrics, 'total_interactions', 'reach'), engagedAccountsPerReachedAccount: ratio(metrics, 'accounts_engaged', 'reach') };
  return { data: { range: data.range, metrics: data.metrics, scope: data.scope, ratios, partial: [...metrics.values()].some(m => m.status !== 'available') || Object.values(ratios).some(r => r.status !== 'available'), interpretation: 'Razões entre totais da mesma janela, não percentuais de pessoas nem taxas oficiais. Não limitadas a 1; alcance/contas engajadas podem ser estimativas e a conta pode incluir anúncios.' }, provenance: { ...result.provenance, derived: true, calculation: 'account_total_ratios', scope: 'requested_account_window' } };
}
function aggregate(values: (number | null)[]): { knownSum: number | null; knownMean: number | null; availablePosts: number; unavailablePosts: number } {
  const known = values.filter((v): v is number => v !== null);
  const sum = known.reduce((a, b) => a + b, 0);
  if (!Number.isFinite(sum)) invalidResult();
  return { knownSum: known.length ? sum : null, knownMean: known.length ? sum / known.length : null, availablePosts: known.length, unavailablePosts: values.length - known.length };
}
export async function hashtagInsights(broker: BrokerClient, since: string, until: string, limit = 3, after?: string): Promise<Json> {
  const input: Invocation = { operation: 'analytics.recent', since, until, limit, ...(after === undefined ? {} : { after }) };
  validateInvocation(input);
  const result = await broker.execute(input), data = result.data;
  if (!result.provenance || data?.range?.since !== since || data?.range?.until !== until || !Array.isArray(data.items) || data.items.length > limit || data.metricPeriod !== 'provider_media_lifetime' || data.rangeFilters !== 'publication_timestamp_only') invalidResult();
  const groups = new Map<string, Map<string, Json>[]>(), seen = new Set<string>();
  let postsWithoutHashtags = 0;
  for (const post of data.items) {
    if (!post || typeof post.id !== 'string' || !/^\d{8,30}$/.test(post.id) || seen.has(post.id) || typeof post.caption !== 'string' || post.insights?.postId !== post.id) invalidResult();
    seen.add(post.id);
    const metrics = checkedMetrics(post.insights.metrics, recentMetrics);
    if ([...metrics.values()].some(m => m.status === 'available' && m.period !== 'lifetime')) invalidResult();
    const caption = post.caption.normalize('NFKC').toLocaleLowerCase('pt-BR');
    const tags = new Set([...caption.matchAll(/(?:^|[^\p{L}\p{N}_])#([\p{L}\p{N}_]+)/gu)].map(m => m[1]!));
    if (tags.size > 100) throw new AppError('BUDGET_EXCEEDED', 'A análise excedeu 100 hashtags distintas em um post.');
    if (!tags.size) postsWithoutHashtags++;
    for (const tag of tags) groups.set(tag, [...(groups.get(tag) ?? []), metrics]);
  }
  const items = [...groups].map(([hashtag, posts]) => ({ hashtag, posts: posts.length, views: aggregate(posts.map(m => m.get('views')!.value)), totalInteractions: aggregate(posts.map(m => m.get('total_interactions')!.value)), sumOfPostReach: { ...aggregate(posts.map(m => m.get('reach')!.value)), uniqueAudience: false }, smallSample: true }));
  items.sort((a, b) => a.totalInteractions.knownSum === null ? b.totalInteractions.knownSum === null ? a.hashtag.localeCompare(b.hashtag, 'pt-BR') : 1 : b.totalInteractions.knownSum === null ? -1 : b.totalInteractions.knownSum - a.totalInteractions.knownSum || a.hashtag.localeCompare(b.hashtag, 'pt-BR'));
  const p = data.pagination;
  if (!p || typeof p.hasMore !== 'boolean' || (p.hasMore && (typeof p.nextCursor !== 'string' || !/^[A-Za-z0-9_=+\/-]{1,2048}$/.test(p.nextCursor)))) invalidResult();
  return { data: { range: data.range, items, postsWithoutHashtags, coverage: data.coverage, metricPeriod: data.metricPeriod, rangeFilters: data.rangeFilters, partial: data.partial || items.some(i => [i.views, i.totalInteractions, i.sumOfPostReach].some(m => m.unavailablePosts > 0)), pagination: { ...p, nextCommand: p.hasMore ? `ravi instagram-thiago-v2 analytics hashtags --since ${since} --until ${until} --limit ${limit} --after '${p.nextCursor}' --json` : null }, interpretation: 'Hashtags dos posts próprios da página. Grupos sobrepostos, sem soma entre hashtags ou inferência causal. Soma de alcance por posts não é audiência única. Métricas acumuladas na coleta; não medem interações ocorridas na janela de publicação.' }, provenance: { ...result.provenance, derived: true, calculation: 'own_hashtag_media_lifetime_groups', scope: 'returned_feed_page' } };
}
