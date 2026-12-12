import { describe, test, expect } from 'bun:test';
import { ACCOUNT_ID, API_VERSION, USERNAME, EXPANSION_OPERATIONS, insightRange, type Invocation } from '../src/contract.ts';
import { ACCOUNT_METRICS, MetaReadAdapter } from '../src/meta-read.ts';
import { executeInstagramRead } from '../src/broker-action.ts';
import { runCli } from '../src/cli.ts';
import { RaviBrokerClient } from '../src/ravi-port.ts';
import { credential, fixture, json, ports, FakeBroker, POST_ID, FAKE_TOKEN } from './fixtures.ts';

const date = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const range = () => ({ since: date(8), until: date(1) });
const inputs = (): Invocation[] => EXPANSION_OPERATIONS.map(operation => ({ operation, ...(operation.startsWith('media.') ? { postId: POST_ID } : range()) }));
export function expansionFixture(u: URL): Response {
  if (u.pathname.endsWith(`/${ACCOUNT_ID}/insights`)) {
    const name = u.searchParams.get('metric');
    return json({ data: [{ name, period: 'day', total_value: name === 'follows_and_unfollows' ? { breakdowns: [{ dimension_keys: ['follow_type'], results: [{ dimension_values: ['FOLLOWS'], value: 0, end_time: '2026-11-20T08:00:00+0000' }, { dimension_values: ['UNFOLLOWS'], value: 2 }] }] } : { value: 0 } }] });
  }
  if (u.pathname.endsWith('/children')) return json({ data: [{ id: '18000000000000002', media_type: 'IMAGE', media_url: 'https://cdn.example.test/child.jpg' }], paging: { next: `https://graph.facebook.com/?access_token=${FAKE_TOKEN}`, cursors: { after: 'CHILD_NEXT' } } });
  return fixture(u);
}
describe('account and media expansion', () => {
  test('broker verifies the new requested window and rejects mismatched provenance', async () => {
    const input: Invocation = { operation: 'account.insights', ...range() };
    const result = await new MetaReadAdapter(credential, async u => expansionFixture(u)).execute(input);
    const run = (response: any) => new RaviBrokerClient(async args => {
      if (args.includes('--help')) return { exitCode: 0, stdout: '--params-json account.insights' };
      const data = args.includes('--params-json') ? { result: response } : args.includes('whoami') ? { contextId: 'fixture', agentId: 'fixture', status: 'active' } : args.includes('check') ? { allowed: true } : { connection: { provider: 'instagram', connection: 'thiago-v2', scopes: ['read'], status: 'active' } };
      return { exitCode: 0, stdout: JSON.stringify(data) };
    });
    expect((await run(result).execute(input)).data.metrics).toHaveLength(9);
    for (const bad of [{ ...result, provenance: { ...result.provenance, period: 'current_at_collection' } }, { ...result, data: { ...result.data, range: { ...result.data.range, since: date(10) } } }]) await expect(run(bad).execute(input)).rejects.toMatchObject({ code: 'BROKER_RESPONSE_INVALID' });
  });

  test('account totals use the fixed account, exact UTC window and total_value without summing time series', async () => {
    const r = range();
    const output = await new MetaReadAdapter(credential, async (u, init) => {
      expect(u.origin).toBe('https://graph.facebook.com'); expect(init.method).toBe('GET');
      expect(u.href).not.toContain(FAKE_TOKEN);
      if (u.pathname.endsWith('/insights')) {
        expect(u.pathname).toBe(`/${API_VERSION}/${ACCOUNT_ID}/insights`);
        expect(u.searchParams.get('since')).toBe(String(Date.parse(`${r.since}T00:00:00Z`) / 1000));
        expect(u.searchParams.get('until')).toBe(String(Date.parse(`${r.until}T00:00:00Z`) / 1000));
        expect(u.searchParams.get('period')).toBe('day'); expect(u.searchParams.get('metric_type')).toBe('total_value');
        expect(u.searchParams.has('breakdown')).toBe(false);
      }
      return expansionFixture(u);
    }).execute({ operation: 'account.insights', ...r });
    expect(output.data.metrics.map((m: any) => m.name)).toEqual([...ACCOUNT_METRICS]);
    expect(output.data.metrics.every((m: any) => m.value === 0 && m.status === 'available')).toBe(true);
    expect(output.data.partial).toBe(false); expect(output.provenance.requests).toBe(10);
    expect(output.provenance.period).toBe('requested_range'); expect(output.data.range.since).toBe(r.since);
  });
  test('empty, suppressed, rejected and nonnumeric metrics stay unavailable, never zero', async () => {
    const output = await new MetaReadAdapter(credential, async u => {
      if (!u.pathname.endsWith('/insights')) return fixture(u);
      const name = u.searchParams.get('metric');
      if (name === 'reach') return json({ data: [] });
      if (name === 'likes') return json({ error: { code: 100, message: FAKE_TOKEN } }, 400);
      if (name === 'shares') return json({ error: { code: 3006, message: FAKE_TOKEN } }, 400);
      return json({ data: [{ name, period: 'day', total_value: { value: 'unknown' } }] });
    }).execute({ operation: 'account.insights', ...range() });
    expect(output.data.metrics.every((m: any) => m.value === null)).toBe(true);
    expect(output.data.metrics.find((m: any) => m.name === 'shares').reason).toBe('insufficient_audience');
    expect(output.data.partial).toBe(true); expect(JSON.stringify(output)).not.toContain(FAKE_TOKEN);
  });
  test('auth, permission and rate errors abort account reads, preserving bounded retries', async () => {
    for (const [code, expected, attempts] of [[190, 'AUTH_EXPIRED', 1], [102, 'AUTH_EXPIRED', 1], [200, 'PROVIDER_PERMISSION_DENIED', 1], [80002, 'RATE_OR_SERVICE_LIMIT', 2]] as const) {
      let count = 0;
      const adapter = new MetaReadAdapter(credential, async u => u.pathname.endsWith('/insights') ? (count++, json({ error: { code, message: FAKE_TOKEN } }, 400)) : fixture(u), async () => {});
      await expect(adapter.execute({ operation: 'account.insights', ...range() })).rejects.toMatchObject({ code: expected });
      expect(count).toBe(attempts);
    }
  });
  test('wrong metric, period, duplicate rows and time series cannot impersonate a total', async () => {
    for (const patch of [{ name: 'other' }, { period: 'lifetime' }, { total_value: [], values: [] }, { total_value: undefined, values: [{ value: 5 }] }, { total_value: { value: -1 } }]) {
      const a = new MetaReadAdapter(credential, async u => u.pathname.endsWith('/insights') ? json({ data: [{ name: u.searchParams.get('metric'), period: 'day', total_value: { value: 2 }, ...patch }] }) : fixture(u));
      await expect(a.execute({ operation: 'account.insights', ...range() })).rejects.toMatchObject({ code: 'PROVIDER_RESPONSE_INVALID' });
    }
    await expect(new MetaReadAdapter(credential, async u => u.pathname.endsWith('/insights') ? json({ data: [{}, {}] }) : fixture(u)).execute({ operation: 'account.insights', ...range() })).rejects.toMatchObject({ code: 'PROVIDER_RESPONSE_INVALID' });
  });
  test('followers separate a real stock zero from provider flow categories and do not infer a net balance', async () => {
    const out = await new MetaReadAdapter(credential, async u => {
      if (u.pathname.endsWith('/insights')) expect(u.searchParams.get('breakdown')).toBe('follow_type');
      return expansionFixture(u);
    }).execute({ operation: 'audience.followers', ...range() });
    expect(out.data.current.value).toBe(0); expect(out.data.current.source).toBe('profile.followers_count');
    expect(out.data.flows.breakdowns[0].results.map((r: any) => r.value)).toEqual([0, 2]);
    expect(out.data.flows.status).toBe('available'); expect(out.data.partial).toBe(false);
    expect(out.data.flows.breakdowns[0].results[0].endTime).toBe('2026-11-20T08:00:00+0000');
    expect(out.data.netChange).toBeNull(); expect(out.data.dailySeriesIncluded).toBe(false);
    expect(out.provenance.requests).toBe(2);
  });
  test('unavailable or malformed flow dimensions cannot look like measured followers', async () => {
    const absent = await new MetaReadAdapter(credential, async u => u.pathname.endsWith('/insights') ? json({ data: [] }) : fixture(u)).execute({ operation: 'audience.followers', ...range() });
    expect(absent.data.partial).toBe(true); expect(absent.data.current.value).toBe(0); expect(absent.data.flows.status).toBe('unavailable');
    for (const breakdowns of [{}, [{ dimension_keys: ['other'], results: [] }], [{ dimension_keys: ['follow_type'], results: [{ dimension_values: ['FOLLOWS'], value: -1 }] }]]) {
      await expect(new MetaReadAdapter(credential, async u => u.pathname.endsWith('/insights') ? json({ data: [{ name: 'follows_and_unfollows', period: 'day', total_value: { breakdowns } }] }) : fixture(u)).execute({ operation: 'audience.followers', ...range() })).rejects.toMatchObject({ code: 'PROVIDER_RESPONSE_INVALID' });
    }
  });
  test('media details verify ownership, preserve missing counts and sanitize links and captions', async () => {
    const out = await new MetaReadAdapter(credential, async u => u.pathname.endsWith(`/${POST_ID}`) ? json({ id: POST_ID, username: USERNAME, media_type: 'VIDEO', media_product_type: 'REELS', like_count: 0, caption: FAKE_TOKEN, media_url: 'https://cdn.example.test/video.mp4', thumbnail_url: `https://example.test/?access_token=${FAKE_TOKEN}` }) : fixture(u)).execute({ operation: 'media.details', postId: POST_ID });
    expect(out.data.likes).toBe(0); expect(out.data.comments).toBeNull(); expect(out.data.thumbnailUrl).toBeNull();
    expect(out.data.mediaUrl).toStartWith('https:'); expect(out.data.childrenIncluded).toBe(false);
    expect(JSON.stringify(out)).not.toContain(FAKE_TOKEN);
  });
  test('children read uses a verified parent, restricted child fields and safe cursor', async () => {
    const out = await new MetaReadAdapter(credential, async u => {
      if (u.pathname.endsWith('/children')) { expect(u.searchParams.get('fields')).not.toMatch(/permalink|caption|like_count|comments_count/); expect(u.searchParams.get('after')).toBe('PREV'); }
      return expansionFixture(u);
    }).execute({ operation: 'media.children', postId: POST_ID, limit: 1, after: 'PREV' });
    expect(out.data.items).toHaveLength(1); expect(out.provenance.requests).toBe(3);
    expect(out.data.pagination.nextCommand).toContain(`media children ${POST_ID} --limit 1 --after 'CHILD_NEXT'`);
    expect(out.data.insightsIncluded).toBe(false); expect(JSON.stringify(out)).not.toContain('access_token');
  });
  test('foreign media and non-album parents stop before reading children', async () => {
    for (const patch of [{ username: 'other' }, { media_type: 'IMAGE' }, { media_product_type: 'STORY' }]) {
      let children = 0;
      const a = new MetaReadAdapter(credential, async u => {
        if (u.pathname.endsWith('/children')) children++;
        return u.pathname.endsWith(`/${POST_ID}`) ? json({ id: POST_ID, username: USERNAME, media_type: 'CAROUSEL_ALBUM', ...patch }) : expansionFixture(u);
      });
      await expect(a.execute({ operation: 'media.children', postId: POST_ID })).rejects.toBeDefined(); expect(children).toBe(0);
    }
  });
  test('empty children are valid; malformed, duplicate and excess children fail closed', async () => {
    const input: Invocation = { operation: 'media.children', postId: POST_ID, limit: 1 };
    const empty = await new MetaReadAdapter(credential, async u => u.pathname.endsWith('/children') ? json({ data: [] }) : fixture(u)).execute(input);
    expect(empty.data.items).toEqual([]);
    for (const body of [{ data: {} }, { data: [{ id: '../bad', media_type: 'IMAGE' }] }, { data: [{ id: POST_ID, media_type: 'IMAGE' }] }, { data: [{}, {}] }, { data: [], paging: { next: 'x' } }]) {
      await expect(new MetaReadAdapter(credential, async u => u.pathname.endsWith('/children') ? json(body) : fixture(u)).execute(input)).rejects.toBeDefined();
    }
  });
  test('invalid range, wrong operation fields and limits fail before identity, secret or HTTP', async () => {
    const invalids = [{ operation: 'account.insights' }, { operation: 'account.insights', since: date(8), until: date(9) }, { operation: 'audience.followers', since: date(95), until: date(94) }, { operation: 'account.insights', since: date(35), until: date(1) }, { operation: 'account.insights', since: date(1), until: date(-1) }, { operation: 'account.insights', since: '2026-02-30', until: date(0) }, { operation: 'profile', ...range() }, { operation: 'media.details', postId: POST_ID, limit: 1 }, { operation: 'media.children', postId: POST_ID, limit: 51 }, { operation: 'media.children', postId: 'invalid' }];
    let identities = 0;
    for (const input of invalids) await expect(executeInstagramRead(input as Invocation, ports({ identity: async () => { identities++; throw new Error('not reached'); } }))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(identities).toBe(0); expect(insightRange(date(30), date(0)).timezone).toBe('UTC');
  });
  test('denials and disabled credentials abort all expansion operations before secret or HTTP', async () => {
    for (const input of inputs()) {
      let touched = 0;
      const f = { resolveSecret: async () => { touched++; return credential; }, http: async () => { touched++; return json({}); } };
      await expect(executeInstagramRead(input, ports({ ...f, allowed: async () => false }))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      await expect(executeInstagramRead(input, ports({ ...f, connection: async () => ({ provider: 'instagram', connection: 'thiago-v2', status: 'disabled', scopes: ['read'] }) }))).rejects.toMatchObject({ code: 'AUTH_DISABLED' });
      expect(touched).toBe(0);
    }
  });
  test('all four CLI commands execute fixtures, provide help and reject bad input', async () => {
    for (const input of inputs()) {
      const args = input.operation.split('.').concat(input.postId ? [input.postId] : ['--since', input.since!, '--until', input.until!]);
      const out: string[] = [];
      expect(await runCli([...args, '--json'], new FakeBroker({ http: async u => expansionFixture(u) }), s => out.push(s))).toBe(0);
      expect(JSON.parse(out.join('')).op).toBe(input.operation);
      const help: string[] = []; expect(await runCli([...args, '--help'], new FakeBroker(), s => help.push(s))).toBe(0);
      for (const text of ['USE', 'LIMITES', 'ON ERROR', 'FONTES']) expect(help.join('')).toContain(text);
    }
    for (const args of [['account', 'insights'], ['media', 'details', 'bad'], ['audience', 'followers', '--since', date(1), '--until', date(2)]]) expect(await runCli([...args, '--json'], new FakeBroker(), () => {})).toBe(2);
  });
  test('old broker refuses new operations without an authenticated read', async () => {
    let reads = 0;
    const client = new RaviBrokerClient(async args => {
      if (args.includes('--help')) return { exitCode: 0, stdout: '--params-json profile stories.list' };
      if (args.includes('--params-json')) reads++;
      const data = args.includes('whoami') ? { contextId: 'fixture', agentId: 'fixture', status: 'active' } : args.includes('check') ? { allowed: true } : { connection: { provider: 'instagram', connection: 'thiago-v2', scopes: ['read'], status: 'active' } };
      return { exitCode: 0, stdout: JSON.stringify(data) };
    });
    for (const input of inputs()) await expect(client.execute(input)).rejects.toMatchObject({ code: 'BROKER_OPERATION_UNAVAILABLE' });
    expect(reads).toBe(0);
  });
});
