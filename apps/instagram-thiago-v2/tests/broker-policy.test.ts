import { expect, test } from 'bun:test';
import { executeInstagramRead, planInstagramRead, type ActionPolicyDecision } from '../src/broker-action.ts';
import { RaviBrokerClient } from '../src/ravi-port.ts';
import { ports, credential, fixture, FAKE_TOKEN } from './fixtures.ts';
import { failure } from '../src/contract.ts';

test('absent, malformed and failed native policy stop before secret or HTTP', async () => {
  for (const policy of [undefined, async () => null, async () => ({}), async () => ({ allowed: true, effect: 'read', approval: {} }), async () => { throw new Error(FAKE_TOKEN); }]) {
    let secrets = 0, requests = 0;
    const audit: unknown[] = [];
    const p = ports({ policy: policy as any, resolveSecret: async () => { secrets++; return credential; }, http: async u => { requests++; return fixture(u); }, audit: async e => { audit.push(e); } });
    await expect(executeInstagramRead({ operation: 'profile' }, p)).rejects.toMatchObject({ code: 'POLICY_UNAVAILABLE' });
    expect(secrets + requests).toBe(0); expect(JSON.stringify(audit)).not.toContain(FAKE_TOKEN);
  }
});

test('denied or non-read policy cannot activate the read adapter', async () => {
  for (const decision of [{ allowed: false, effect: 'read' }, { allowed: true, effect: 'write' }, { allowed: true, effect: 'destructive' }]) {
    let touched = false;
    const p = ports({ policy: async () => ({ ...decision, approval: { required: false, satisfied: false } }) as ActionPolicyDecision, resolveSecret: async () => { touched = true; return credential; } });
    await expect(executeInstagramRead({ operation: 'profile' }, p)).rejects.toMatchObject({ code: 'POLICY_DENIED' }); expect(touched).toBe(false);
  }
});

test('required native approval blocks execution until satisfied', async () => {
  let secrets = 0, requests = 0;
  const p = ports({ policy: async () => ({ allowed: true, effect: 'read', approval: { required: true, satisfied: false } }), resolveSecret: async () => { secrets++; return credential; }, http: async u => { requests++; return fixture(u); } });
  await expect(executeInstagramRead({ operation: 'profile' }, p)).rejects.toMatchObject({ code: 'APPROVAL_REQUIRED', exitCode: 3 });
  expect(secrets + requests).toBe(0);
});

test('native policy receives the exact immutable invocation and trusted caller before secret', async () => {
  const order: string[] = [];
  const result = await executeInstagramRead({ operation: 'profile' }, ports({ policy: async (input, caller) => {
    expect(input).toEqual({ operation: 'profile' }); expect(Object.isFrozen(input)).toBe(true);
    expect(caller).toEqual({ contextId: 'fixture-context', agentId: 'fixture-agent' }); order.push('policy');
    return { allowed: true, effect: 'read', approval: { required: true, satisfied: true } };
  }, resolveSecret: async () => { order.push('secret'); return credential; } }));
  expect(order).toEqual(['policy', 'secret']); expect(result.provenance.account).toBe('thiago_freire');
});

test('dry-run reports pending approval without resolving secret or performing HTTP', async () => {
  let touched = 0;
  const result = await planInstagramRead({ operation: 'profile' }, ports({ policy: async () => ({ allowed: true, effect: 'read', approval: { required: true, satisfied: false } }), resolveSecret: async () => { touched++; return credential; }, http: async u => { touched++; return fixture(u); } }));
  expect(result).toMatchObject({ status: 'planned', dryRun: true, secretResolved: false, approval: { required: true, satisfied: false }, result: null });
  expect(touched).toBe(0);
});

test('planning cannot bypass capability or connection-scope restrictions', async () => {
  for (const override of [{ allowed: async () => false }, { connection: async () => ({ provider: 'instagram', connection: 'thiago-v2', status: 'active', scopes: [] }) }]) {
    let policy = 0, secrets = 0;
    await expect(planInstagramRead({ operation: 'profile' }, ports({ ...override, policy: async () => { policy++; return { allowed: true, effect: 'read', approval: { required: false, satisfied: false } }; }, resolveSecret: async () => { secrets++; return credential; } }))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(policy + secrets).toBe(0);
  }
});

test('client preserves an approval block with nonzero exit and sanitized text', async () => {
  const client = new RaviBrokerClient(async () => ({ exitCode: 3, stdout: JSON.stringify({ success: false, error: { code: 'APPROVAL_REQUIRED', message: FAKE_TOKEN } }) }));
  try { await client.execute({ operation: 'profile' }); throw new Error('expected'); }
  catch (e) { expect(e).toMatchObject({ code: 'APPROVAL_REQUIRED', exitCode: 3 }); expect(JSON.stringify(failure(e, 'profile'))).not.toContain(FAKE_TOKEN); }
});
