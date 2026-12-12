import { describe, test, expect } from 'bun:test';
import { mkdtempSync, rmSync, existsSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { USERNAME, ACCOUNT_ID, AppError, type Json } from '../src/contract.ts';
import { searchMedia, topMedia, formatSummary, sampleOptions } from '../src/organic.ts';
import { HistoryStore, captureHistory, compareHistory } from '../src/history.ts';
import type { BrokerClient } from '../src/ravi-port.ts';
import { runCli } from '../src/cli.ts';

function broker(items: Json[] = [
  { id: '1111111111', caption: 'Café #Café #cafeteria', type: 'IMAGE', likes: 0, comments: 3 },
  { id: '2222222222', caption: 'Outro #cafeteria', type: 'VIDEO', productType: 'REELS', likes: null, comments: 10 },
  { id: '3333333333', caption: 'Algo', type: 'IMAGE', likes: 2, comments: null },
], at = '2026-10-29T10:00:00Z', followers: number | null = 5): BrokerClient {
  return { health: async () => ({ configured: true }), execute: async input => ({
    data: input.operation === 'profile' ? { id: ACCOUNT_ID, username: USERNAME, followers, following: null, posts: 3 }
      : { items, pagination: { hasMore: true, nextCursor: 'NEXT', returned: items.length, limit: input.limit } },
    provenance: { provider: 'fixture', synthetic: true, account: USERNAME, accountId: ACCOUNT_ID, collectedAt: at, collectionStartedAt: at, requests: 2 },
  }) };
}
const sample = { limit: 20 };
describe('organic sample analysis', () => {
  test('literal caption and exact Unicode hashtag search preserve sample coverage', async () => {
    const b = broker();
    expect((await searchMedia(b, sample, 'CAFÉ', 'caption')).data.items).toHaveLength(1);
    const x = await searchMedia(b, sample, '#cafe\u0301', 'hashtag');
    expect(x.data.items).toHaveLength(1); expect(x.data.coverage.sampled).toBe(3);
    expect(x.data.coverage.hasMore).toBe(true); expect(x.data.coverage.representsWholeAccount).toBe(false);
    expect(x.data.pagination.nextCommand).toContain('media search'); expect(x.data.pagination.nextCommand).toContain("--after 'NEXT'"); expect(x.provenance.synthetic).toBe(true);
  });
  test('invalid input fails before broker and no regex interpretation of caption search', async () => {
    let calls = 0; const b = { ...broker(), execute: async () => { calls++; throw new Error(); } };
    for (const [q, mode] of [['', 'caption'], ['two words', 'hashtag'], ['hi', 'other']]) await expect(searchMedia(b, sample, q!, mode!)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    await expect(topMedia(b, sample, 'reach')).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    for (const limit of [0, 51, 1.1, NaN]) expect(() => sampleOptions(limit)).toThrow();
    expect(() => sampleOptions(20, '$(oops)')).toThrow(); expect(calls).toBe(0);
    expect((await searchMedia(broker(), sample, '.*', 'caption')).data.matches).toBe(0);
  });
  test('ranking excludes missing values from scoring but keeps genuine zero', async () => {
    const x = await topMedia(broker(), sample, 'likes');
    expect(x.data.items.map((p: Json) => p.id)).toEqual(['3333333333', '1111111111', '2222222222']);
    expect(x.data.items.map((p: Json) => p.score)).toEqual([2, 0, null]);
    const y = await topMedia(broker(), sample, 'likes_comments');
    expect(y.data.items.map((p: Json) => p.score)).toEqual([3, null, null]);
    expect(y.data.unavailable).toBe(2);
  });
  test('format summary reports available sample and small sample explicitly', async () => {
    const x = await formatSummary(broker(), sample);
    const image = x.data.items.find((p: Json) => p.type === 'IMAGE');
    expect(image.counters.likes).toEqual({ knownSum: 2, knownMean: 1, available: 2, unavailable: 0 });
    expect(image.counters.comments.unavailable).toBe(1);
    expect(image.smallSample).toBe(true);
    expect(x.data.items.find((p: Json) => p.type === 'REELS').counters.likes.knownSum).toBeNull();
  });
  test('provider errors remain fatal; malformed oversized samples rejected', async () => {
    await expect(formatSummary({ ...broker(), execute: async () => { throw new AppError('AUTH_UNAVAILABLE', 'unavailable'); } }, sample)).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    await expect(topMedia(broker(), { limit: 1 }, 'likes')).rejects.toMatchObject({ code: 'PROVIDER_RESPONSE_INVALID' });
    expect((await formatSummary(broker([]), sample)).data.items).toEqual([]);
  });
});

describe('durable counters history', () => {
  test('capture is idempotent, rejects changed request and persists no captions or comments', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ig-history-'));
    try {
      const store = new HistoryStore(join(dir, 'state/history.db'));
      expect(store.list().items).toEqual([]); expect(existsSync(store.path)).toBe(false);
      const first = await captureHistory(broker(), store, 'first', sample);
      expect(JSON.stringify(first)).not.toContain('cafeteria'); expect(first.data.media[0].likes).toBe(0);
      const again = await captureHistory({ ...broker(), execute: async () => { throw new Error('must not recollect'); } }, store, 'first', sample);
      expect(again.data.id).toBe(first.data.id); expect(again.data.reused).toBe(true);
      await expect(captureHistory(broker(), store, 'first', { limit: 10 })).rejects.toMatchObject({ code: 'IDEMPOTENCY_CONFLICT' });
      expect(store.list().pagination.total).toBe(1);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('denied context and partial provider failure never persist snapshots', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ig-history-'));
    try {
      const store = new HistoryStore(join(dir, 'state/history.db'));
      await expect(captureHistory({ ...broker(), health: async () => { throw new AppError('PERMISSION_DENIED', 'denied'); } }, store, 'key', sample)).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      const b = broker(); const original = b.execute;
      b.execute = async input => { if (input.operation === 'feed') throw new AppError('AUTH_UNAVAILABLE', 'unavailable'); return original(input); };
      await expect(captureHistory(b, store, 'key', sample)).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
      expect(existsSync(store.path)).toBe(false);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('compare reports overlap, null and negative deltas without inventing lost posts', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ig-history-'));
    try {
      const store = new HistoryStore(join(dir, 'state/history.db'));
      const a = await captureHistory(broker(), store, 'a', sample);
      const b = await captureHistory(broker([{ id: '1111111111', likes: 0, comments: 1 }, { id: '4444444444', likes: 100, comments: 0 }], '2026-10-30T10:00:00Z', 3), store, 'b', sample);
      const x = compareHistory(store, a.data.id, b.data.id);
      expect(x.data.profile.followersNetChange).toBe(-2); expect(x.data.profile.followingNetChange).toBeNull();
      expect(x.data.items).toEqual([{ id: '1111111111', likesDelta: 0, commentsDelta: -2 }]);
      expect(x.data.overlap).toEqual({ compared: 1, initialSample: 3, finalSample: 2 });
      expect(() => compareHistory(store, b.data.id, a.data.id)).toThrow();
      expect(() => store.get('../private')).toThrow();
      const page = store.list(1, 0); expect(page.items[0].id).toBe(b.data.id); expect(page.pagination.nextOffset).toBe(1);
      expect(store.list(1, 1).items[0].id).toBe(a.data.id);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
  test('real CLI all new commands, help, usage and denied write', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'ig-history-'));
    try {
      const services = { history: new HistoryStore(join(dir, 'state/history.db')), authorizeHistoryWrite: async () => {} };
      for (const args of [['media', 'search', 'café'], ['analytics', 'top'], ['analytics', 'formats'], ['history', 'capture', '--key', 'a'], ['history', 'list']]) {
        const output: string[] = [];
        expect(await runCli([...args, '--json'], broker(), x => output.push(x), services)).toBe(0);
        expect(output).toHaveLength(1); expect(JSON.parse(output[0]!).success).toBe(true);
      }
      const first = services.history.list().items[0].id;
      const second = await captureHistory(broker([], '2026-10-30T10:00:00Z'), services.history, 'b', sample);
      const output: string[] = [];
      expect(await runCli(['history', 'compare', first, second.data.id, '--json'], broker(), x => output.push(x), services)).toBe(0);
      expect(await runCli(['history', 'capture'], broker(), () => {}, services)).toBe(2);
      expect(await runCli(['analytics', 'top', '--metric', 'reach'], broker(), () => {}, services)).toBe(2);
      const help: string[] = [];
      expect(await runCli(['history', 'capture', '--help'], broker(), x => help.push(x), services)).toBe(0);
      for (const section of ['USE:', 'NÃO USE:', 'EXAMPLES:', 'ON ERROR:', 'FONTES:']) expect(help.join('')).toContain(section);
      expect(await runCli(['history', 'capture', '--key', 'denied'], broker(), () => {}, { ...services, authorizeHistoryWrite: async () => { throw new AppError('PERMISSION_DENIED', 'denied', false, 3); } })).toBe(3);
      expect(services.history.list().pagination.total).toBe(2);
    } finally { rmSync(dir, { recursive: true, force: true }); }
  });
});
