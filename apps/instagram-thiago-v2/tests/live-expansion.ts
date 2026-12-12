// Production acceptance for the six organic operations and optional Stories.
// Writes only two local counter snapshots through the authorized public alias.
// Never reads credentials or persists captions, comments, URLs or raw CLI output.
import { writeFileSync } from 'node:fs';
import { ACCOUNT_ID, API_VERSION, APP_ID, USERNAME, AppError, type Json } from '../src/contract.ts';
import { runRavi, type CommandRunner } from '../src/ravi-port.ts';

type Options = { captureKey: string; stories?: boolean; progress?: (report: Json) => void };
const snapshotId = (value: unknown): value is string => typeof value === 'string' && /^snapshot_[a-f0-9]{24}$/.test(value);
const date = (value: unknown) => typeof value === 'string' && Number.isFinite(Date.parse(value));
const code = (value: unknown) => typeof value === 'string' && /^[A-Z][A-Z0-9_]{0,63}$/.test(value) ? value : 'VALIDATION_FAILED';
const requireValue = (condition: unknown, error: string): void => { if (!condition) throw new Error(error); };
const metaOrigin = (p: Json) => p?.provider === 'meta' && p.synthetic !== true && p.account === USERNAME && p.accountId === ACCOUNT_ID
  && p.apiVersion === API_VERSION && date(p.collectionStartedAt) && date(p.collectedAt)
  && Date.parse(p.collectedAt) >= Date.parse(p.collectionStartedAt) && Number.isInteger(p.requests) && p.requests > 0 && p.requests <= 20;

export async function validateExpansion(options: Options, run: CommandRunner = args => runRavi(args, 120_000)): Promise<Json> {
  const report: Json = { account: USERNAME, source: 'production_app_alias', synthetic: false, startedAt: new Date().toISOString(), passed: false,
    checks: [], operationCoverage: [], pending: [], localCounterSnapshots: true, providerContentPersisted: false };
  const coverage = new Set<string>();
  const publish = () => { report.operationCoverage = [...coverage]; options.progress?.(structuredClone(report)); };
  async function call(operation: string, args: string[], validate: (data: Json, provenance: Json) => void, label = operation): Promise<Json> {
    try {
      const response = await run([APP_ID, ...args, '--json']);
      let outer: Json;
      try { outer = JSON.parse(response.stdout); } catch { throw new Error('INVALID_ROUTER_JSON'); }
      const envelope = outer?.result;
      if (response.exitCode !== 0 || outer?.ok !== true || envelope?.success !== true) throw new Error(code(envelope?.error?.code ?? outer?.error?.code));
      requireValue(envelope.app === APP_ID && envelope.account === USERNAME && envelope.op === operation, 'RESULT_IDENTITY_INVALID');
      requireValue(outer.childContextId && outer.callerContextId && outer.childContextId !== outer.callerContextId, 'CHILD_CONTEXT_INVALID');
      const p = envelope.provenance;
      const local = operation.startsWith('history.');
      requireValue(local ? p?.provider === 'local_history' && p.account === USERNAME && p.synthetic !== true && date(p.collectedAt) : metaOrigin(p), 'PROVENANCE_INVALID');
      requireValue(envelope.data && typeof envelope.data === 'object' && !Array.isArray(envelope.data), 'DATA_INVALID');
      validate(envelope.data, p);
      coverage.add(operation);
      report.checks.push({ operation, label, passed: true, childContextVerified: true, provider: p.provider, collectedAt: p.collectedAt });
      publish();
      return envelope.data;
    } catch (error) {
      report.checks.push({ operation, label, passed: false, errorCode: code(error instanceof AppError ? error.code : error instanceof Error ? error.message : null) });
      publish(); throw error;
    }
  }
  const sample = (data: Json) => requireValue(data.coverage?.scope === 'returned_feed_page' && data.coverage.representsWholeAccount === false
    && Number.isInteger(data.coverage.sampled) && data.coverage.sampled >= 0 && data.coverage.sampled <= 5, 'SAMPLE_INVALID');
  try {
    requireValue(/^[A-Za-z0-9_-]{1,90}$/.test(options.captureKey), 'CAPTURE_KEY_INVALID');
    const ranked = await call('analytics.top', ['analytics', 'top', '--metric', 'likes_comments', '--limit', '5'], data => {
      sample(data); requireValue(data.metric === 'likes_comments' && Array.isArray(data.items) && data.items.length === data.coverage.sampled, 'RANKING_INVALID');
      const scores = data.items.map((item: Json) => item.score);
      requireValue(scores.every((s: unknown) => s === null || (typeof s === 'number' && Number.isFinite(s))), 'RANKING_INVALID');
      requireValue(scores.every((s: number | null, index: number) => index === 0 || s === null || (scores[index - 1] !== null && scores[index - 1] >= s)), 'RANKING_INVALID');
    });
    const word = ranked.items.map((item: Json) => typeof item.caption === 'string' ? item.caption.match(/[\p{L}\p{N}_]{2,40}/u)?.[0] : null).find(Boolean);
    report.search = { queryFromSample: !!word };
    await call('media.search', ['media', 'search', word ?? 'ravi', '--mode', 'caption', '--limit', '5'], data => {
      sample(data); requireValue(Array.isArray(data.items) && data.matches === data.items.length && data.items.length <= data.coverage.sampled, 'SEARCH_INVALID');
    });
    await call('analytics.formats', ['analytics', 'formats', '--limit', '5'], data => {
      sample(data); requireValue(Array.isArray(data.items) && data.items.every((item: Json) => ['IMAGE', 'VIDEO', 'REELS', 'CAROUSEL_ALBUM', 'UNKNOWN'].includes(item.type)
        && Number.isInteger(item.posts) && item.posts > 0) && data.items.reduce((sum: number, item: Json) => sum + item.posts, 0) === data.coverage.sampled, 'FORMATS_INVALID');
    });
    const capture = async (suffix: string, replay = false) => call('history.capture', ['history', 'capture', '--key', `${options.captureKey}-${suffix}`, '--limit', '5', '--execute'], data => {
      requireValue(snapshotId(data.id) && data.account === USERNAME && data.synthetic === false && date(data.collectedAt)
        && Array.isArray(data.sources) && data.sources.length === 2 && data.sources.every(metaOrigin)
        && Array.isArray(data.media) && data.media.length <= 5, 'SNAPSHOT_INVALID');
      requireValue(!replay || data.reused === true, 'SNAPSHOT_REPLAY_INVALID');
    }, replay ? 'capture-idempotent-replay' : `capture-${suffix}`);
    const first = await capture('a');
    const replay = await capture('a', true);
    requireValue(first.id === replay.id && first.collectedAt === replay.collectedAt, 'SNAPSHOT_REPLAY_INVALID');
    const second = await capture('b');
    requireValue(second.id !== first.id && Date.parse(second.collectedAt) > Date.parse(first.collectedAt), 'SNAPSHOT_ORDER_INVALID');
    report.snapshots = { from: first.id, to: second.id, replayReused: true };
    await call('history.list', ['history', 'list', '--limit', '50', '--offset', '0'], data => {
      requireValue(Array.isArray(data.items) && data.items.length <= 50 && data.pagination?.total >= 2, 'HISTORY_LIST_INVALID');
      requireValue([first.id, second.id].every(id => data.items.some((item: Json) => item.id === id && item.synthetic === false)), 'SNAPSHOTS_NOT_IN_LIST');
    });
    await call('history.compare', ['history', 'compare', first.id, second.id], (data, p) => {
      requireValue(data.from === first.id && data.to === second.id && data.period?.since === first.collectedAt && data.period?.until === second.collectedAt
        && Array.isArray(data.items) && data.overlap?.compared === data.items.length
        && JSON.stringify(p.sourceSnapshots) === JSON.stringify([first.id, second.id]), 'COMPARISON_INVALID');
    });
    if (options.stories) {
      const stories = await call('stories.list', ['stories', 'list', '--limit', '5'], data => {
        requireValue(Array.isArray(data.items) && data.items.length <= 5 && data.availability === 'active_at_collection' && data.historicalArchive === false, 'STORIES_INVALID');
        requireValue(data.items.every((item: Json) => typeof item.id === 'string' && /^\d{8,30}$/.test(item.id) && item.productType === 'STORY'), 'STORIES_INVALID');
      });
      report.stories = { returned: stories.items.length };
      if (!stories.items.length) report.pending.push({ operation: 'stories.insights', reason: 'NO_ACTIVE_STORY_IN_SAMPLE' });
      else await call('stories.insights', ['stories', 'insights', stories.items[0].id], data => {
        const names = ['views','reach','replies','shares','total_interactions','follows','profile_visits','navigation'];
        requireValue(data.storyId === stories.items[0].id && data.productType === 'STORY' && data.aggregation === 'media_object' && data.historicalArchive === false
          && Array.isArray(data.metrics) && data.metrics.length === 8 && new Set(data.metrics.map((m: Json) => m.name)).size === 8
          && data.metrics.every((m: Json) => names.includes(m.name) && ['available','unavailable'].includes(m.status)
            && (m.status === 'available' ? typeof m.value === 'number' && Number.isFinite(m.value) : m.value === null)), 'STORY_METRICS_INVALID');
        report.stories.availableMetrics = data.metrics.filter((m: Json) => m.status === 'available').map((m: Json) => m.name);
        if (!report.stories.availableMetrics.length) report.pending.push({ operation: 'stories.insights', reason: 'NO_AVAILABLE_STORY_METRICS' });
      });
    }
    report.passed = coverage.size === (options.stories ? 8 : 6) && report.pending.length === 0;
  } catch (error) {
    report.failureCode = code(error instanceof AppError ? error.code : error instanceof Error ? error.message : null);
  }
  report.finishedAt = new Date().toISOString(); publish(); return report;
}

if (import.meta.main) {
  const [destination, captureKey, ...flags] = Bun.argv.slice(2);
  if (!destination || !captureKey || flags.some(flag => flag !== '--stories')) {
    console.error('Usage: bun app/tests/live-expansion.ts <sanitized-report.json> <capture-key> [--stories]'); process.exitCode = 2;
  } else {
    const report = await validateExpansion({ captureKey, stories: flags.includes('--stories'), progress: r => writeFileSync(destination, JSON.stringify(r, null, 2) + '\n') });
    console.log(JSON.stringify({ passed: report.passed, operations: report.operationCoverage, pending: report.pending, failureCode: report.failureCode ?? null }));
    process.exitCode = report.passed ? 0 : 1;
  }
}
