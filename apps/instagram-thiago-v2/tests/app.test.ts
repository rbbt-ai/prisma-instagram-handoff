import { describe, expect, test } from 'bun:test';
import { AppError, ACCOUNT_ID, USERNAME, failure, type Invocation } from '../src/contract.ts';
import { MetaReadAdapter } from '../src/meta-read.ts';
import { executeInstagramRead } from '../src/broker-action.ts';
import { runCli } from '../src/cli.ts';
import { RaviBrokerClient } from '../src/ravi-port.ts';
import { POST_ID, FAKE_TOKEN, credential, json, profile, fixture, ports, FakeBroker } from './fixtures.ts';

describe('provider adapter', () => {
  test('missing or wrong credential causes zero HTTP', async () => {
    let calls = 0; const http = async () => { calls++; return json({}); };
    for (const value of ['{}', 'invalid', credential.replace(ACCOUNT_ID, '9999999999')]) expect(() => new MetaReadAdapter(value, http)).toThrow();
    expect(calls).toBe(0);
  });
  test('profile keeps genuine zero and missing numeric null', async () => {
    const x = await new MetaReadAdapter(credential, async u => fixture(u)).execute({ operation: 'profile' });
    expect(x.data.followers).toBe(0); expect(x.data.following).toBeNull(); expect(x.provenance.account).toBe(USERNAME);
    expect(x.provenance.collectedAt).toMatch(/Z$/);
  });
  test('wrong provider identity stops before feed', async () => {
    let calls = 0;
    const adapter = new MetaReadAdapter(credential, async () => { calls++; return json({ ...profile, username: 'other' }); });
    await expect(adapter.execute({ operation: 'feed' })).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' }); expect(calls).toBe(1);
  });
  test('foreign post stops before comments or insights', async () => {
    for (const operation of ['post.comments', 'post.insights'] as const) {
      const paths: string[] = [];
      const a = new MetaReadAdapter(credential, async u => { paths.push(u.pathname); return u.pathname.endsWith(ACCOUNT_ID) ? fixture(u) : json({ id: POST_ID, username: 'other' }); });
      await expect(a.execute({ operation, postId: POST_ID })).rejects.toMatchObject({ code: 'MEDIA_NOT_OWNED' }); expect(paths).toHaveLength(2);
    }
  });
  test('GET only, fixed HTTPS host, header auth, redirect blocked, bounded cursor', async () => {
    const a = new MetaReadAdapter(credential, async (u, init) => {
      expect(u.origin).toBe('https://graph.facebook.com'); expect(init.method).toBe('GET'); expect(init.redirect).toBe('error');
      expect(u.href).not.toContain(FAKE_TOKEN); expect(new Headers(init.headers).get('Authorization')).toBe(`Bearer ${FAKE_TOKEN}`);
      if (u.pathname.endsWith('/media')) expect(u.searchParams.get('after')).toBe('CURSOR_ONE');
      return fixture(u);
    });
    const x = await a.execute({ operation: 'feed', limit: 1, after: 'CURSOR_ONE' });
    expect(x.data.pagination.hasMore).toBe(true); expect(x.data.pagination.nextCursor).toBe('CURSOR_TWO'); expect(JSON.stringify(x)).not.toContain(FAKE_TOKEN); expect(JSON.stringify(x)).not.toContain('access_token');
  });
  test('malformed provider paging and collection fail explicitly', async () => {
    for (const response of [{}, { data: {}, paging: {} }, { data: [], paging: { next: 'https://example.test' } }, { data: [], paging: { next: 'x', cursors: { after: "';echo nope" } } }]) {
      const a = new MetaReadAdapter(credential, async u => u.pathname.endsWith(ACCOUNT_ID) ? fixture(u) : json(response));
      await expect(a.execute({ operation: 'feed' })).rejects.toBeInstanceOf(AppError);
    }
  });
  test('carousel reads album metrics, preserves zero and unavailable status', async () => {
    const paths: string[] = [];
    const x = await new MetaReadAdapter(credential, async u => { paths.push(u.pathname); return fixture(u); }).execute({ operation: 'post.insights', postId: POST_ID });
    expect(x.data.aggregation).toBe('media_object'); expect(x.data.partial).toBe(true);
    expect(x.data.metrics.find((m: any) => m.name === 'views').value).toBe(0);
    expect(x.data.metrics.find((m: any) => m.name === 'saved').value).toBeNull();
    expect(x.data.metrics.find((m: any) => m.name === 'shares').reason).toBe('provider_rejected_metric');
    expect(paths.some(p => p.endsWith('/children'))).toBe(false); expect(JSON.stringify(x)).not.toContain(FAKE_TOKEN);
  });
  test('values series and provider end_time are preserved', async () => {
    const x = await new MetaReadAdapter(credential, async u => u.pathname.endsWith('/insights') ? json({ data: [{ name: u.searchParams.get('metric'), period: 'lifetime', values: [{ value: 7, end_time: '2026-10-13T07:00:00Z' }] }] }) : fixture(u)).execute({ operation: 'post.insights', postId: POST_ID });
    expect(x.data.metrics[0].value).toBe(7); expect(x.data.metrics[0].endTime).toBe('2026-10-13T07:00:00Z');
  });
  test('provider token and permission errors stay fatal, without raw message', async () => {
    for (const [code, expected] of [[190, 'AUTH_EXPIRED'], [10, 'PROVIDER_PERMISSION_DENIED']] as const) {
      const a = new MetaReadAdapter(credential, async () => json({ error: { code, message: FAKE_TOKEN } }, 400));
      try { await a.execute({ operation: 'profile' }); throw new Error('expected failure'); } catch (e) { expect(e).toMatchObject({ code: expected }); expect(JSON.stringify(failure(e, 'profile'))).not.toContain(FAKE_TOKEN); }
    }
  });
  test('rate limits retry only once', async () => {
    let calls = 0, pauses = 0;
    const a = new MetaReadAdapter(credential, async () => { calls++; return json({ error: { code: 4 } }, 429); }, async () => { pauses++; });
    await expect(a.execute({ operation: 'profile' })).rejects.toMatchObject({ code: 'RATE_OR_SERVICE_LIMIT' }); expect(calls).toBe(2); expect(pauses).toBe(1);
  });
  test('HTML outage responses obey HTTP retry limits without echoing content', async () => {
    for (const status of [429, 502, 503]) {
      let calls = 0;
      const a = new MetaReadAdapter(credential, async () => { calls++; return new Response(FAKE_TOKEN, { status }); }, async () => {});
      await expect(a.execute({ operation: 'profile' })).rejects.toMatchObject({ code: 'RATE_OR_SERVICE_LIMIT' });
      expect(calls).toBe(2);
    }
    let calls = 0;
    const a = new MetaReadAdapter(credential, async u => ++calls === 1 ? new Response('<html>outage</html>', { status: 502 }) : fixture(u), async () => {});
    expect((await a.execute({ operation: 'profile' })).data.username).toBe(USERNAME); expect(calls).toBe(2);
  });
  test('non-JSON auth errors remain fatal and are not retried', async () => {
    for (const [status, code] of [[401, 'AUTH_EXPIRED'], [403, 'PROVIDER_PERMISSION_DENIED']] as const) {
      let calls = 0;
      const a = new MetaReadAdapter(credential, async () => { calls++; return new Response(FAKE_TOKEN, { status }); });
      await expect(a.execute({ operation: 'profile' })).rejects.toMatchObject({ code }); expect(calls).toBe(1);
    }
  });
  test('adapter cannot be reused after success or invalid input', async () => {
    for (const invalidFirst of [false, true]) {
      let calls = 0;
      const a = new MetaReadAdapter(credential, async u => { calls++; return fixture(u); });
      if (invalidFirst) await expect(a.execute(null as unknown as Invocation)).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
      else await a.execute({ operation: 'profile' });
      await expect(a.execute({ operation: 'profile' })).rejects.toMatchObject({ code: 'ADAPTER_CONSUMED' });
      await expect(a.profile()).rejects.toMatchObject({ code: 'ADAPTER_CONSUMED' });
      expect(calls).toBe(invalidFirst ? 0 : 1);
    }
  });
  test('expired operation budget performs no HTTP', async () => {
    let now = 0, calls = 0;
    const a = new MetaReadAdapter(credential, async () => { calls++; return json({}); }, async () => {}, () => now);
    now = 50_000; await expect(a.execute({ operation: 'profile' })).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' }); expect(calls).toBe(0);
  });
  test('provider response and network failure are sanitized', async () => {
    for (const http of [async () => new Response('not json'), async () => { throw new Error(FAKE_TOKEN); }]) {
      try { await new MetaReadAdapter(credential, http).execute({ operation: 'profile' }); throw new Error('expected'); } catch (e) { expect(JSON.stringify(failure(e, 'profile'))).not.toContain(FAKE_TOKEN); }
    }
  });
});

describe('broker boundary', () => {
  test('both capabilities and active metadata precede secret resolution', async () => {
    const order: string[] = [];
    await executeInstagramRead({ operation: 'profile' }, ports({ identity: async () => { order.push('identity'); return { contextId: 'fixture', agentId: 'fixture' }; }, allowed: async (p, t) => { order.push(p + ':' + t); return true; }, connection: async () => { order.push('metadata'); return { provider: 'instagram', connection: 'thiago-v2', status: 'active', scopes: ['read'] }; }, resolveSecret: async () => { order.push('secret'); return credential; } }));
    expect(order).toEqual(['identity', 'use:credential', 'execute:instagram', 'metadata', 'secret']);
  });
  test('each denied capability blocks secret and HTTP', async () => {
    for (const denied of ['use', 'execute']) {
      let reads = 0, calls = 0;
      await expect(executeInstagramRead({ operation: 'profile' }, ports({ allowed: async p => p !== denied, resolveSecret: async () => { reads++; return credential; }, http: async u => { calls++; return fixture(u); } }))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      expect(reads).toBe(0); expect(calls).toBe(0);
    }
  });
  test('missing or disabled connection blocks secret and HTTP', async () => {
    for (const connection of [null, { provider: 'instagram', connection: 'thiago-v2', status: 'disabled', scopes: ['read'] }]) {
      let reads = 0, calls = 0;
      await expect(executeInstagramRead({ operation: 'profile' }, ports({ connection: async () => connection, resolveSecret: async () => { reads++; return credential; }, http: async u => { calls++; return fixture(u); } }))).rejects.toBeInstanceOf(AppError);
      expect(reads + calls).toBe(0);
    }
  });
  test('invalid input and unrecognized fields fail before identity/secret', async () => {
    let identity = 0;
    for (const input of [null, [], 'profile', { operation: 'feed', limit: -1 }, { operation: 'post.comments', postId: '../secret' }, { operation: 'profile', account: 'other' }, { operation: 'feed', after: '$(cmd)' }]) {
      await expect(executeInstagramRead(input as Invocation, ports({ identity: async () => { identity++; return { contextId: 'f', agentId: 'f' }; } }))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    expect(identity).toBe(0);
  });
  test('audit contains no secret or backend error', async () => {
    const events: any[] = [];
    await expect(executeInstagramRead({ operation: 'profile' }, ports({ resolveSecret: async () => { throw new Error(FAKE_TOKEN); }, audit: async e => { events.push(e); } }))).rejects.toMatchObject({ code: 'AUTH_UNAVAILABLE' });
    expect(events.at(-1).errorCode).toBe('AUTH_UNAVAILABLE'); expect(JSON.stringify(events)).not.toContain(FAKE_TOKEN);
  });
});

describe('CLI and runtime boundary', () => {
  test('every operation runs with JSON through the real Commander CLI', async () => {
    for (const args of [['health'], ['health', '--remote'], ['profile'], ['feed'], ['post', 'last'], ['post', 'comments', POST_ID], ['post', 'insights', POST_ID], ['overview']]) {
      const out: string[] = []; expect(await runCli([...args, '--json'], new FakeBroker(), x => out.push(x))).toBe(0);
      expect(out).toHaveLength(1); const x = JSON.parse(out[0]!); expect(x.success).toBe(true); expect(x.account).toBe(USERNAME);
      if (args[0] !== 'health' || args[1] === '--remote') expect(x.provenance.synthetic).toBe(true);
    }
  });
  test('invalid/missing/unknown flags produce one JSON envelope and exit 2', async () => {
    for (const args of [['feed', '--limit', 'no'], ['feed', '--limit', '51'], ['post', 'comments'], ['profile', '--account', 'other'], ['unknown']]) {
      const out: string[] = []; expect(await runCli([...args, '--json'], new FakeBroker(), x => out.push(x))).toBe(2); expect(out).toHaveLength(1); expect(JSON.parse(out[0]!).error.code).toBe('INVALID_ARGUMENT');
    }
  });
  test('all operation help texts provide examples, failures and sources', async () => {
    for (const args of [['health'], ['profile'], ['feed'], ['post', 'last'], ['post', 'comments'], ['post', 'insights'], ['overview']]) {
      const out: string[] = []; expect(await runCli([...args, '--help'], new FakeBroker(), x => out.push(x))).toBe(0);
      for (const label of ['EXAMPLES', 'ON ERROR', 'FONTES', '--json']) expect(out.join('')).toContain(label);
    }
  });
  test('domain failure retains nonzero exit and sanitized JSON', async () => {
    const out: string[] = [];
    const code = await runCli(['profile', '--json'], new FakeBroker({ allowed: async () => false }), x => out.push(x));
    expect(code).toBe(1); expect(JSON.parse(out[0]!).error.code).toBe('PERMISSION_DENIED');
  });
  test('unimplemented native adapter fails without broker exec or credential retrieval', async () => {
    const calls: string[][] = [];
    const r = new RaviBrokerClient(async args => { calls.push(args);
      const stdout = args[0] === 'context' && args[1] === 'whoami' ? JSON.stringify({ contextId: 'f', agentId: 'f', status: 'active' }) : args[0] === 'context' ? JSON.stringify({ allowed: true }) : args.includes('show') ? JSON.stringify({ connection: { provider: 'instagram', connection: 'thiago-v2', status: 'active', scopes: ['read'] } }) : 'Usage: broker exec --provider --connection --action';
      return { exitCode: 0, stdout };
    });
    await expect(r.execute({ operation: 'profile' })).rejects.toMatchObject({ code: 'BROKER_ADAPTER_UNAVAILABLE' });
    expect(calls.some(x => x.includes('--execute'))).toBe(false); expect((await r.health()).externalVerified).toBe(false);
  });
});
