import { expect, test } from 'bun:test';
import { RaviBrokerClient, type CommandRunner } from '../src/ravi-port.ts';
import { ACCOUNT_ID, API_VERSION, USERNAME, failure, type Invocation } from '../src/contract.ts';
import { FAKE_TOKEN } from './fixtures.ts';

// Synthetic responses to the proposed native boundary. No Ravi or Meta I/O.
const valid = () => ({ data: { username: USERNAME }, provenance: { provider: 'meta', account: USERNAME, accountId: ACCOUNT_ID, apiVersion: API_VERSION, collectionStartedAt: '2026-10-13T20:00:00Z', collectedAt: '2026-10-13T20:00:01Z', requests: 1, period: 'current_at_collection' } });
function mock(result: unknown, exitCode = 0, scopes: string[] = ['read']) {
  const calls: string[][] = [];
  const run: CommandRunner = async args => {
    calls.push(args);
    if (args.includes('--help')) return { exitCode: 0, stdout: 'Usage: broker exec --params-json <json>' };
    const body = args.includes('whoami') ? { status: 'active', contextId: 'fixture-context', agentId: 'fixture-agent' }
      : args.includes('check') ? { allowed: true }
      : args.includes('show') ? { connection: { provider: 'instagram', connection: 'thiago-v2', status: 'active', scopes } }
      : result;
    return { exitCode: args.includes('--params-json') ? exitCode : 0, stdout: JSON.stringify(body) };
  };
  return { client: new RaviBrokerClient(run), calls };
}

test('broker client accepts complete provenance and sends only validated read input', async () => {
  const body = valid(), { client, calls } = mock({ result: body });
  expect(await client.execute({ operation: 'profile' })).toEqual(body);
  const call = calls.find(c => c.includes('--params-json'))!;
  expect(call.slice(0, 3)).toEqual(['credentials', 'instagram-thiago-v2', 'read']);
  expect(call).not.toContain('--provider');
  expect(call).not.toContain('--execute');
  expect(JSON.parse(call[call.indexOf('--params-json') + 1]!)).toEqual({ operation: 'profile' });
});

test('broker client rejects incomplete, synthetic, foreign and overriding result envelopes', async () => {
  const variations = [
    { result: { data: {}, provenance: { account: USERNAME } } },
    { result: { ...valid(), success: true } },
    { result: { ...valid(), data: [] } },
    ...[{ provider: 'fixture' }, { synthetic: true }, { accountId: '9999999999' }, { apiVersion: 'v1.0' }, { collectedAt: 'invalid' }, { collectedAt: '2026-10-12T20:00:00Z' }, { requests: 0 }, { requests: 21 }, { period: 'unspecified' }].map(p => ({ result: { ...valid(), provenance: { ...valid().provenance, ...p } } })),
  ];
  for (const body of variations) await expect(mock(body).client.execute({ operation: 'profile' })).rejects.toMatchObject({ code: 'BROKER_RESPONSE_INVALID' });
});

test('invalid input and missing connection scope stop before executing the broker', async () => {
  const a = mock({ result: valid() });
  await expect(a.client.execute(null as unknown as Invocation)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' }); expect(a.calls).toHaveLength(0);
  const b = mock({ result: valid() }, 0, []);
  await expect(b.client.execute({ operation: 'profile' })).rejects.toMatchObject({ code: 'PERMISSION_DENIED' }); expect(b.calls.some(c => c.includes('--params-json'))).toBe(false);
});

test('known broker errors preserve recovery category without leaking raw messages', async () => {
  for (const [code, retryable] of [['AUTH_EXPIRED', false], ['MEDIA_NOT_OWNED', false], ['RATE_OR_SERVICE_LIMIT', true], ['TIMEOUT', true]] as const) {
    const { client } = mock({ success: false, error: { code, message: FAKE_TOKEN, retryable: !retryable } }, 1);
    try { await client.execute({ operation: 'profile' }); throw new Error('expected failure'); }
    catch (e) { expect(e).toMatchObject({ code, retryable }); expect(JSON.stringify(failure(e, 'profile'))).not.toContain(FAKE_TOKEN); }
  }
});

test('malformed JSON envelopes and unknown errors fail safely', async () => {
  for (const stdout of ['null', '[]', 'true', 'invalid']) {
    const client = new RaviBrokerClient(async () => ({ exitCode: 0, stdout }));
    await expect(client.execute({ operation: 'profile' })).rejects.toMatchObject({ code: 'RAVI_RESPONSE_INVALID' });
  }
  const { client } = mock({ success: false, error: { code: FAKE_TOKEN, message: FAKE_TOKEN } }, 1);
  await expect(client.execute({ operation: 'profile' })).rejects.toMatchObject({ code: 'RAVI_ACTION_DENIED' });
});
