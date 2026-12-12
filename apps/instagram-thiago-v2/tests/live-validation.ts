// Read-only acceptance harness. Production aliases only; never reads credentials.
// Run after the native connection and broker action are ready:
// bun app/tests/live-validation.ts <sanitized-report.json>
import { writeFileSync } from 'node:fs';
import { APP_ID, ACCOUNT_ID, USERNAME, API_VERSION, AppError, type Json } from '../src/contract.ts';
import { runRavi, type CommandRunner } from '../src/ravi-port.ts';

// The complete alias includes router startup and several bounded Ravi commands
// before the broker's 40-second provider budget. Do not use the inner command
// deadline for this outer acceptance call.
export async function validateLive(run: CommandRunner = args => runRavi(args, 120_000)): Promise<Json> {
  const report: Json = { account: USERNAME, startedAt: new Date().toISOString(), passed: false, source: 'production_app_alias', synthetic: false, checks: [], formats: {}, operationCoverage: [], requests: 0, commentsContentPersisted: false };
  const coverage = new Set<string>();
  async function call(operation: string, args: string[], label = operation): Promise<Json> {
    let result: Awaited<ReturnType<CommandRunner>>;
    try { result = await run([APP_ID, ...args, '--json']); }
    catch (e) {
      report.checks.push({ operation, label, passed: false, errorCode: e instanceof AppError ? e.code : 'RUNNER_FAILED' });
      throw e;
    }
    let outer: Json;
    try { outer = JSON.parse(result.stdout); } catch {
      report.checks.push({ operation, label, passed: false, exitCode: result.exitCode, stdoutBytes: Buffer.byteLength(result.stdout), errorCode: 'INVALID_ROUTER_JSON' });
      throw new Error('INVALID_ROUTER_JSON');
    }
    const envelope = outer?.result;
    const ok = result.exitCode === 0 && outer.ok === true && envelope?.success === true && envelope.app === APP_ID && envelope.account === USERNAME && envelope.op === operation;
    const errorCode = typeof envelope?.error?.code === 'string' ? envelope.error.code : typeof outer?.error?.code === 'string' ? outer.error.code : 'ALIAS_FAILED';
    if (!ok) {
      report.checks.push({ operation, label, passed: false, exitCode: result.exitCode, errorCode: /^[A-Z][A-Z0-9_]{0,63}$/.test(errorCode) ? errorCode : 'ALIAS_FAILED' });
      throw new Error('ALIAS_FAILED');
    }
    const p = envelope.provenance;
    const local = operation === 'health' && !args.includes('--remote');
    const validOrigin = local ? p?.provider === 'ravi' : p?.provider === 'meta' && p.synthetic !== true && p.account === USERNAME && p.accountId === ACCOUNT_ID && p.apiVersion === API_VERSION && Number.isInteger(p.requests) && p.requests > 0 && p.requests <= 20;
    const child = !!outer.childContextId && !!outer.callerContextId && outer.childContextId !== outer.callerContextId;
    if (!validOrigin || !child) {
      report.checks.push({ operation, label, passed: false, errorCode: !validOrigin ? 'PROVENANCE_INVALID' : 'CHILD_CONTEXT_INVALID' });
      throw new Error('UNVERIFIED_RESULT');
    }
    report.checks.push({ operation, label, passed: true, childContextVerified: true, provider: p.provider, collectedAt: p.collectedAt, requests: local ? 0 : p.requests });
    if (!local) { coverage.add(operation); report.requests += p.requests; }
    if (report.requests > 80) throw new Error('HARNESS_BUDGET_EXCEEDED');
    return envelope.data;
  }
  try {
    const health = await call('health', ['health'], 'health-local');
    if (health.brokerAdapterAvailable !== true) throw new Error('BROKER_ADAPTER_UNAVAILABLE');
    await call('health', ['health', '--remote'], 'health-remote');
    const profile = await call('profile', ['profile']);
    if (profile.id !== ACCOUNT_ID || profile.username !== USERNAME) throw new Error('ACCOUNT_MISMATCH');
    const feed = await call('feed', ['feed', '--limit', '20']);
    if (!Array.isArray(feed.items) || feed.items.length > 20) throw new Error('FEED_INVALID');
    const latest = await call('post.last', ['post', 'last']);
    await call('overview', ['overview']);
    if (typeof latest.id !== 'string' || !/^\d{8,30}$/.test(latest.id)) throw new Error('MEDIA_ID_INVALID');
    const comments = await call('post.comments', ['post', 'comments', latest.id, '--limit', '3']);
    if (!Array.isArray(comments.items) || comments.items.length > 3) throw new Error('COMMENTS_INVALID');
    report.comments = { returned: comments.items.length, repliesIncluded: comments.repliesIncluded === true, partial: comments.pagination?.hasMore === true };
    const selectors: Record<string, (post: Json) => boolean> = { image: p => p.type === 'IMAGE', carousel: p => p.type === 'CAROUSEL_ALBUM', reel: p => p.type === 'VIDEO' && p.productType === 'REELS' };
    for (const [format, select] of Object.entries(selectors)) {
      const item = feed.items.find(select);
      if (!item) { report.formats[format] = { checked: false, reason: 'not_in_sample' }; continue; }
      if (typeof item.id !== 'string' || !/^\d{8,30}$/.test(item.id)) throw new Error('MEDIA_ID_INVALID');
      const insights = await call('post.insights', ['post', 'insights', item.id], `insights-${format}`);
      if (!Array.isArray(insights.metrics) || insights.aggregation !== 'media_object') throw new Error('INSIGHTS_INVALID');
      report.formats[format] = { checked: true, postId: item.id, partial: insights.partial, metrics: insights.metrics.map((m: Json) => ({ name: m.name, status: m.status, reason: m.reason, valueIsNull: m.value === null, period: m.period })) };
    }
    if (feed.pagination?.hasMore === true) {
      const cursor = feed.pagination.nextCursor;
      if (typeof cursor !== 'string' || !/^[A-Za-z0-9_=+\/-]{1,2048}$/.test(cursor)) throw new Error('CURSOR_INVALID');
      const next = await call('feed', ['feed', '--limit', '5', '--after', cursor], 'feed-next-page');
      if (!Array.isArray(next.items) || next.items.length > 5) throw new Error('FEED_INVALID');
      const firstIds = new Set(feed.items.map((p: Json) => p.id));
      report.pagination = { checked: true, distinctFromFirstPage: next.items.every((p: Json) => !firstIds.has(p.id)), returned: next.items.length };
    } else report.pagination = { checked: false, reason: 'no_next_page' };
    report.operationCoverage = [...coverage];
    report.passed = coverage.size === 7 && Object.values(report.formats).every((f: any) => f.checked === true) && report.pagination?.checked === true && report.pagination.distinctFromFirstPage === true;
  } catch (e) {
    const code = e instanceof AppError ? e.code : e instanceof Error ? e.message : '';
    report.failureCode = /^[A-Z][A-Z0-9_]{0,63}$/.test(code) ? code : 'HARNESS_FAILED';
  }
  report.operationCoverage = [...coverage];
  report.finishedAt = new Date().toISOString();
  return report;
}

if (import.meta.main) {
  const destination = Bun.argv[2];
  if (!destination) { console.error('Usage: bun app/tests/live-validation.ts <sanitized-report.json>'); process.exitCode = 2; }
  else {
    const report = await validateLive();
    writeFileSync(destination, JSON.stringify(report, null, 2) + '\n');
    console.log(JSON.stringify({ passed: report.passed, checks: report.checks.length, requests: report.requests, failureCode: report.failureCode ?? null }));
    process.exitCode = report.passed ? 0 : 1;
  }
}
