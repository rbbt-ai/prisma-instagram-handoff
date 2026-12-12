import { expect, test } from 'bun:test';
import { validateLive } from './live-validation.ts';
import { ACCOUNT_ID, API_VERSION, APP_ID, USERNAME, AppError } from '../src/contract.ts';

test('acceptance records timeout and malformed output without retaining provider content', async () => {
  const timeout = await validateLive(async () => { throw new AppError('RAVI_TIMEOUT', 'Tempo excedido.', true); });
  expect(timeout.passed).toBe(false);
  expect(timeout.failureCode).toBe('RAVI_TIMEOUT');
  expect(timeout.checks[0]).toEqual({ operation: 'health', label: 'health-local', passed: false, errorCode: 'RAVI_TIMEOUT' });
  const malformed = await validateLive(async () => ({ exitCode: 143, stdout: 'PRIVATE_INVALID_OUTPUT' }));
  expect(malformed.failureCode).toBe('INVALID_ROUTER_JSON');
  expect(malformed.checks[0].exitCode).toBe(143);
  expect(JSON.stringify(malformed)).not.toContain('PRIVATE_INVALID_OUTPUT');
});

test('live harness stops at missing native adapter without attempting provider reads', async () => {
  let calls = 0;
  const report = await validateLive(async () => { calls++; return { exitCode: 0, stdout: JSON.stringify({ ok: true, callerContextId: 'parent-fixture', childContextId: 'child-fixture', result: { app: APP_ID, account: USERNAME, op: 'health', success: true, data: { brokerAdapterAvailable: false }, provenance: { provider: 'ravi' } } }) }; });
  expect(report.passed).toBe(false); expect(report.failureCode).toBe('BROKER_ADAPTER_UNAVAILABLE'); expect(calls).toBe(1); expect(report.requests).toBe(0);
});

test('acceptance report covers read operations without retaining comments, names, cursors or context identifiers', async () => {
  const content = 'SENSITIVE_FIXTURE_COMMENT';
  const report = await validateLive(async args => {
    const operation = args[1] === 'post' ? `post.${args[2]}` : args[1]!;
    const local = operation === 'health' && !args.includes('--remote');
    const data = operation === 'health' ? { brokerAdapterAvailable: true }
      : operation === 'profile' ? { id: ACCOUNT_ID, username: USERNAME }
      : operation === 'feed' ? { items: args.includes('--after') ? [{ id: '1000000004' }] : [{ id: '1000000001', type: 'IMAGE' }, { id: '1000000002', type: 'CAROUSEL_ALBUM' }, { id: '1000000003', type: 'VIDEO', productType: 'REELS' }], pagination: { hasMore: true, nextCursor: 'PRIVATE_CURSOR_FIXTURE' } }
      : operation === 'post.last' ? { id: '1000000001' }
      : operation === 'post.comments' ? { items: [{ text: content, username: 'PRIVATE_FIXTURE_AUTHOR' }] }
      : operation === 'post.insights' ? { aggregation: 'media_object', partial: true, metrics: [{ name: 'views', status: 'unavailable', value: null, reason: 'not_returned', period: null }] } : {};
    return { exitCode: 0, stdout: JSON.stringify({ ok: true, callerContextId: 'PARENT_FIXTURE_ID', childContextId: 'CHILD_FIXTURE_ID', result: { app: APP_ID, account: USERNAME, op: operation, success: true, data, provenance: { provider: local ? 'ravi' : 'meta', account: USERNAME, accountId: ACCOUNT_ID, apiVersion: API_VERSION, requests: 1 } } }) };
  });
  expect(report.passed).toBe(true); expect(report.operationCoverage).toHaveLength(7); expect(report.comments.returned).toBe(1);
  expect(report.formats.carousel.partial).toBe(true); expect(report.formats.carousel.metrics[0].valueIsNull).toBe(true);
  for (const secret of [content, 'PRIVATE_FIXTURE_AUTHOR', 'PRIVATE_CURSOR_FIXTURE', 'PARENT_FIXTURE_ID', 'CHILD_FIXTURE_ID']) expect(JSON.stringify(report)).not.toContain(secret);
});
