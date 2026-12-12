import { expect, test } from 'bun:test';
import { validateExpansion } from './live-expansion.ts';
import { ACCOUNT_ID, API_VERSION, APP_ID, USERNAME, type Json } from '../src/contract.ts';
import type { CommandRunner } from '../src/ravi-port.ts';

function fixture(change: (op: string, envelope: Json) => void = () => {}) {
  const calls: string[][] = [];
  const first = 'snapshot_aaaaaaaaaaaaaaaaaaaaaaaa', second = 'snapshot_bbbbbbbbbbbbbbbbbbbbbbbb';
  const start = '2026-11-24T19:00:00.000Z', end = '2026-11-24T19:00:02.000Z';
  let captures = 0;
  const origin = { provider: 'meta', account: USERNAME, accountId: ACCOUNT_ID, apiVersion: API_VERSION,
    collectionStartedAt: start, collectedAt: end, requests: 2 };
  const coverage = { scope: 'returned_feed_page', representsWholeAccount: false, sampled: 1 };
  const run: CommandRunner = async args => {
    calls.push(args);
    const op = `${args[1]}.${args[2]}`;
    const history = args[1] === 'history';
    let data: Json = {}, provenance: Json = history ? { provider: 'local_history', account: USERNAME, synthetic: false, collectedAt: end } : { ...origin };
    if (op === 'analytics.top') data = { metric: 'likes_comments', items: [{ score: 3, caption: 'PRIVATECAPTION fixture' }], coverage };
    if (op === 'media.search') data = { items: [{ caption: 'PRIVATECAPTION fixture' }], matches: 1, coverage };
    if (op === 'analytics.formats') data = { items: [{ type: 'IMAGE', posts: 1 }], coverage };
    if (op === 'history.capture') {
      captures++;
      const isSecond = args[args.indexOf('--key') + 1]?.endsWith('-b');
      data = { id: isSecond ? second : first, account: USERNAME, synthetic: false, collectedAt: isSecond ? end : start,
        sources: [{ ...origin }, { ...origin }], media: [{ id: '1000000001' }], reused: captures === 2 };
    }
    if (op === 'history.list') data = { items: [{ id: first, synthetic: false }, { id: second, synthetic: false }], pagination: { total: 2 } };
    if (op === 'history.compare') {
      data = { from: first, to: second, period: { since: start, until: end }, items: [], overlap: { compared: 0 } };
      provenance = { ...provenance, sourceSnapshots: [first, second] };
    }
    if (op === 'stories.list') data = { items: [{ id: '18000000000000001', productType: 'STORY', mediaUrl: 'https://private.example/media' }], availability: 'active_at_collection', historicalArchive: false };
    if (op === 'stories.insights') data = { storyId: '18000000000000001', productType: 'STORY', aggregation: 'media_object', historicalArchive: false, metrics: ['views','reach','replies','shares','total_interactions','follows','profile_visits','navigation'].map((name, index) => ({ name, status: index === 0 ? 'available' : 'unavailable', value: index === 0 ? 0 : null })) };
    const envelope = { app: APP_ID, op, account: USERNAME, success: true, data, provenance };
    change(op, envelope);
    return { exitCode: 0, stdout: JSON.stringify({ ok: true, childContextId: 'PRIVATE_CHILD_ID', callerContextId: 'PRIVATE_PARENT_ID', result: envelope }) };
  };
  return { run, calls };
}

test('expansion acceptance covers six installed operations and two Stories without retaining content', async () => {
  const f = fixture(); const progress: Json[] = [];
  const report = await validateExpansion({ captureKey: 'validation', stories: true, progress: r => progress.push(r) }, f.run);
  expect(report.passed).toBe(true); expect(report.operationCoverage).toHaveLength(8);
  expect(report.snapshots.replayReused).toBe(true); expect(report.stories.availableMetrics).toEqual(['views']);
  expect(f.calls.filter(args => args[1] === 'history' && args[2] === 'capture').every(args => args.includes('--execute'))).toBe(true);
  expect(progress.length).toBeGreaterThan(8);
  for (const secret of ['PRIVATECAPTION', 'private.example', 'PRIVATE_CHILD_ID', 'PRIVATE_PARENT_ID']) expect(JSON.stringify({ report, progress })).not.toContain(secret);
});

test('empty Story list leaves insights pending and never claims full validation', async () => {
  const f = fixture((op, envelope) => { if (op === 'stories.list') envelope.data.items = []; });
  const report = await validateExpansion({ captureKey: 'validation', stories: true }, f.run);
  expect(report.passed).toBe(false); expect(report.operationCoverage).toHaveLength(7);
  expect(report.pending).toEqual([{ operation: 'stories.insights', reason: 'NO_ACTIVE_STORY_IN_SAMPLE' }]);
  expect(f.calls.some(args => args[1] === 'stories' && args[2] === 'insights')).toBe(false);
});

test('organic acceptance does not invoke uninstalled Stories and rejects unsafe capture key before calls', async () => {
  const f = fixture(); const report = await validateExpansion({ captureKey: 'validation' }, f.run);
  expect(report.passed).toBe(true); expect(report.operationCoverage).toHaveLength(6);
  expect(f.calls.some(args => args[1] === 'stories')).toBe(false);
  const empty = fixture(); const invalid = await validateExpansion({ captureKey: 'invalid key' }, empty.run);
  expect(invalid.failureCode).toBe('CAPTURE_KEY_INVALID'); expect(empty.calls).toHaveLength(0);
});

test('synthetic or foreign provenance stops before local captures and further reads', async () => {
  for (const alter of [(p: Json) => p.synthetic = true, (p: Json) => p.accountId = '999999999', (p: Json) => p.collectedAt = 'invalid']) {
    const f = fixture((_op, envelope) => alter(envelope.provenance));
    const report = await validateExpansion({ captureKey: 'validation' }, f.run);
    expect(report.passed).toBe(false); expect(report.failureCode).toBe('PROVENANCE_INVALID'); expect(f.calls).toHaveLength(1);
  }
});

test('snapshot replay must reuse the same capture and compare requires a later observation', async () => {
  const f = fixture((op, envelope) => { if (op === 'history.capture') envelope.data.reused = false; });
  const report = await validateExpansion({ captureKey: 'validation' }, f.run);
  expect(report.failureCode).toBe('SNAPSHOT_REPLAY_INVALID');
  expect(f.calls.some(args => args[2] === 'compare')).toBe(false);
  const ordered = fixture((op, envelope) => { if (op === 'history.capture') envelope.data.collectedAt = '2026-11-24T19:00:00.000Z'; });
  expect((await validateExpansion({ captureKey: 'validation' }, ordered.run)).failureCode).toBe('SNAPSHOT_ORDER_INVALID');
});

test('snapshot source must be real and malformed/provider failures are sanitized', async () => {
  const f = fixture((op, envelope) => { if (op === 'history.capture') envelope.data.sources[0].synthetic = true; });
  expect((await validateExpansion({ captureKey: 'validation' }, f.run)).failureCode).toBe('SNAPSHOT_INVALID');
  const malformed = await validateExpansion({ captureKey: 'validation' }, async () => ({ exitCode: 1, stdout: 'PRIVATE_RAW_RESPONSE' }));
  expect(malformed.failureCode).toBe('INVALID_ROUTER_JSON'); expect(JSON.stringify(malformed)).not.toContain('PRIVATE_RAW_RESPONSE');
  const denied = await validateExpansion({ captureKey: 'validation' }, async () => ({ exitCode: 3, stdout: JSON.stringify({ ok: false, error: { code: 'PERMISSION_DENIED', message: 'PRIVATE_ERROR' } }) }));
  expect(denied.failureCode).toBe('PERMISSION_DENIED'); expect(JSON.stringify(denied)).not.toContain('PRIVATE_ERROR');
});

test('rejects an invalid ranking or fabricated Story metrics', async () => {
  const rank = fixture((op, envelope) => { if (op === 'analytics.top') { envelope.data.coverage.sampled = 2; envelope.data.items = [{ score: null }, { score: 3 }]; } });
  expect((await validateExpansion({ captureKey: 'validation' }, rank.run)).failureCode).toBe('RANKING_INVALID');
  const story = fixture((op, envelope) => { if (op === 'stories.insights') envelope.data.metrics[1].value = 0; });
  expect((await validateExpansion({ captureKey: 'validation', stories: true }, story.run)).failureCode).toBe('STORY_METRICS_INVALID');
});

test('all unavailable Story metrics remain pending; zero is still a valid available value', async () => {
  const f = fixture((op, envelope) => {
    if (op === 'stories.insights') for (const metric of envelope.data.metrics) { metric.status = 'unavailable'; metric.value = null; }
  });
  const report = await validateExpansion({ captureKey: 'validation', stories: true }, f.run);
  expect(report.passed).toBe(false); expect(report.operationCoverage).toHaveLength(8);
  expect(report.pending).toEqual([{ operation: 'stories.insights', reason: 'NO_AVAILABLE_STORY_METRICS' }]);
});
