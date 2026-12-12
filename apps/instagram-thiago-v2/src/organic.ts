import { AppError, invalid, numeric, type Json } from './contract.ts';
import type { BrokerClient } from './ravi-port.ts';

export const ORGANIC_OPERATIONS = ['media.search', 'analytics.top', 'analytics.formats', 'history.capture', 'history.list', 'history.compare'] as const;
export type OrganicOperation = typeof ORGANIC_OPERATIONS[number];
export type SampleOptions = { limit: number; after?: string };
export function sampleOptions(limit: unknown, after?: unknown): SampleOptions {
  const n = Number(limit);
  if (!Number.isInteger(n) || n < 1 || n > 50) invalid('Use --limit entre 1 e 50.');
  if (after !== undefined && (typeof after !== 'string' || !/^[A-Za-z0-9_=+\/-]{1,2048}$/.test(after))) invalid('Cursor inválido. Use o cursor da página anterior.');
  return { limit: n, ...(after === undefined ? {} : { after: after as string }) };
}
export async function sample(broker: BrokerClient, options: SampleOptions): Promise<Json> {
  const result = await broker.execute({ operation: 'feed', ...options });
  if (!Array.isArray(result.data?.items) || result.data.items.length > options.limit || !result.provenance) throw new AppError('PROVIDER_RESPONSE_INVALID', 'Amostra de publicações inválida.');
  return result;
}
const format = (item: Json): string => item.type === 'VIDEO' && item.productType === 'REELS' ? 'REELS' : ['IMAGE', 'CAROUSEL_ALBUM', 'VIDEO'].includes(item.type) ? item.type : 'UNKNOWN';
const score = (item: Json, metric: string): number | null => metric === 'likes_comments'
  ? numeric(item.likes) !== null && numeric(item.comments) !== null ? item.likes + item.comments : null
  : numeric(item[metric]);
function provenance(source: Json, calculation: string): Json {
  return { ...source, derived: true, calculation, scope: 'returned_feed_page', period: 'media_counters_at_collection' };
}
function coverage(feed: Json): Json {
  return { sampled: feed.items.length, scope: 'returned_feed_page', hasMore: feed.pagination?.hasMore === true, representsWholeAccount: false };
}
const quote = (value: string): string => "'" + value.replaceAll("'", "'\\''") + "'";
function page(feed: Json, options: SampleOptions, command: string): Json {
  const p = feed.pagination ?? {};
  return { ...p, nextCommand: p.hasMore === true && typeof p.nextCursor === 'string'
    ? `${command} --limit ${options.limit} --after ${quote(p.nextCursor)} --json` : null };
}
export async function searchMedia(broker: BrokerClient, options: SampleOptions, query: string, mode: string): Promise<Json> {
  if (typeof query !== 'string' || !query.trim() || query.length > 200) invalid('Informe uma busca entre 1 e 200 caracteres.');
  if (!['caption', 'hashtag'].includes(mode)) invalid('Use --mode caption ou hashtag.');
  const needle = query.trim().normalize('NFKC').toLocaleLowerCase('pt-BR').replace(mode === 'hashtag' ? /^#/ : /$^/, '');
  if (mode === 'hashtag' && !/^[\p{L}\p{N}_]+$/u.test(needle)) invalid('Informe uma única hashtag, sem espaços.');
  const result = await sample(broker, options);
  const items = result.data.items.filter((item: Json) => {
    const caption = String(item.caption ?? '').normalize('NFKC').toLocaleLowerCase('pt-BR');
    return mode === 'caption' ? caption.includes(needle) : [...caption.matchAll(/(?:^|[^\p{L}\p{N}_])#([\p{L}\p{N}_]+)/gu)].some(m => m[1] === needle);
  });
  return { data: { query, mode, items, matches: items.length, coverage: coverage(result.data), pagination: { ...page(result.data, options, `ravi instagram-thiago-v2 media search ${quote(query)} --mode ${mode}`), note: 'O cursor avança a página de origem; não indica o total de resultados da busca.' } }, provenance: provenance(result.provenance, 'own_caption_filter') };
}
export async function topMedia(broker: BrokerClient, options: SampleOptions, metric: string): Promise<Json> {
  if (!['likes', 'comments', 'likes_comments'].includes(metric)) invalid('Use --metric likes, comments ou likes_comments.');
  const result = await sample(broker, options);
  const rows = result.data.items.map((item: Json, index: number) => ({ ...item, score: score(item, metric), index }));
  const unavailable = rows.filter((r: Json) => r.score === null).length;
  rows.sort((a: Json, b: Json) => a.score === null ? b.score === null ? a.index - b.index : 1 : b.score === null ? -1 : b.score - a.score || a.index - b.index);
  return { data: { metric, items: rows.map(({ index, ...item }: Json) => item), unavailable, coverage: coverage(result.data), pagination: page(result.data, options, `ravi instagram-thiago-v2 analytics top --metric ${metric}`),
    interpretation: 'Ranking da página consultada por contadores acumulados. Não é taxa de engajamento, não inclui salvamentos/compartilhamentos e não controla idade da publicação.' }, provenance: provenance(result.provenance, 'sample_counter_ranking') };
}
export async function formatSummary(broker: BrokerClient, options: SampleOptions): Promise<Json> {
  const result = await sample(broker, options);
  const groups = new Map<string, Json[]>();
  for (const item of result.data.items) { const key = format(item); groups.set(key, [...(groups.get(key) ?? []), item]); }
  const items = [...groups].map(([type, posts]) => {
    const totals: Json = {};
    for (const metric of ['likes', 'comments']) {
      const values = posts.map(p => numeric(p[metric])).filter((n): n is number => n !== null);
      totals[metric] = { knownSum: values.length ? values.reduce((a, b) => a + b, 0) : null, knownMean: values.length ? values.reduce((a, b) => a + b, 0) / values.length : null, available: values.length, unavailable: posts.length - values.length };
    }
    return { type, posts: posts.length, counters: totals, smallSample: posts.length < 5 };
  });
  return { data: { items, coverage: coverage(result.data), pagination: page(result.data, options, 'ravi instagram-thiago-v2 analytics formats'), interpretation: 'Comparação descritiva da amostra; contadores acumulados e idades de publicação diferentes. Não conclui que um formato causa desempenho melhor.' }, provenance: provenance(result.provenance, 'sample_format_counters') };
}
