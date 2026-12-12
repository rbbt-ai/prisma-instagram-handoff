import { describe, test, expect } from 'bun:test';
import { ACCOUNT_ID, USERNAME, API_VERSION, type Invocation, type Json } from '../src/contract.ts';
import { MetaReadAdapter } from '../src/meta-read.ts';
import { executeInstagramRead } from '../src/broker-action.ts';
import { runCli } from '../src/cli.ts';
import { accountEngagement, hashtagInsights } from '../src/analysis.ts';
import { RaviBrokerClient, type BrokerClient } from '../src/ravi-port.ts';
import { credential, fixture, analysisFixture, ports, FakeBroker, json, POST_ID, FAKE_TOKEN } from './fixtures.ts';
const date = (days: number) => new Date(Date.now() - days * 86_400_000).toISOString().slice(0, 10);
const range = () => ({ since: date(8), until: date(1) });
const nativeInputs = (): Invocation[] => [{ operation: 'audience.insights' }, { operation: 'media.recent', ...range() }, { operation: 'analytics.recent', ...range() }];
const demo = (results: unknown[], keys = ['timeframe', 'country'], patch: Json = {}) => ({ data: [{ name: 'follower_demographics', period: 'lifetime', total_value: { breakdowns: [{ dimension_keys: keys, results }] }, ...patch }] });
const demoAdapter = (body: unknown, status = 200) => new MetaReadAdapter(credential, async u => u.pathname.endsWith('/insights') ? json(body, status) : fixture(u));
const feedAdapter = (rows: Json[], rest: (u: URL) => Response = fixture) => new MetaReadAdapter(credential, async u => u.pathname.endsWith('/media') ? json({ data: rows, paging: { next: 'https://example.test', cursors: { after: 'NEXT' } } }) : rest(u));
const post = (id = POST_ID, timestamp = date(3) + 'T12:00:00Z') => ({ id, caption: '#Café #cafe\u0301 #Outro', username: USERNAME, media_type: 'IMAGE', media_product_type: 'FEED', timestamp });
const fake: BrokerClient = new FakeBroker({ http: async u => analysisFixture(u) });

describe('demographic contract', () => {
  test('fixed account GET keeps requested dimension, provider timeframe and true zero, without census percentages', async () => {
    const r = await new MetaReadAdapter(credential, async (u, init) => {
      expect(init.method).toBe('GET'); expect(u.origin).toBe('https://graph.facebook.com'); expect(u.href).not.toContain(FAKE_TOKEN);
      if (u.pathname.endsWith('/insights')) {
        expect(u.pathname).toBe(`/${API_VERSION}/${ACCOUNT_ID}/insights`);
        expect(u.searchParams.get('period')).toBe('lifetime'); expect(u.searchParams.get('metric_type')).toBe('total_value');
        expect(u.searchParams.get('metric')).toBe('engaged_audience_demographics'); expect(u.searchParams.get('breakdown')).toBe('gender');
        expect(u.searchParams.has('since')).toBe(false); expect(u.searchParams.has('until')).toBe(false);
      }
      return analysisFixture(u);
    }).execute({ operation: 'audience.insights', audience: 'engaged', breakdown: 'gender', timeframe: 'this_week' });
    expect(r.data.items[0].value).toBe(0); expect(r.data.items[0].providerTimeframe).toBe('THIS_WEEK');
    expect(r.data.coverage.representsWholeAudience).toBe(false); expect(r.data.coverage.percentagesComputed).toBe(false);
    expect(r.data.status).toBe('available'); expect(r.provenance.period).toBe('provider_demographic_timeframe'); expect(r.provenance.requests).toBe(2);
  });
  test('empty, suppressed and missing categories are unavailable rather than a measured zero', async () => {
    for (const body of [{ data: [] }, demo([]), demo([], ['country'], { total_value: {} })]) {
      const r = await demoAdapter(body).execute({ operation: 'audience.insights' });
      expect(r.data.status).toBe('unavailable'); expect(r.data.items).toEqual([]); expect(r.data.partial).toBe(true);
    }
    for (const code of [100, 3006]) {
      const r = await demoAdapter({ error: { code, message: FAKE_TOKEN } }, 400).execute({ operation: 'audience.insights' });
      expect(r.data.status).toBe('unavailable'); expect(r.data.providerCode).toBe(code); expect(JSON.stringify(r)).not.toContain(FAKE_TOKEN);
    }
  });
  test('partial category values remain null; known categories and alternate timeframe labels are preserved', async () => {
    const r = await demoAdapter(demo([{ dimension_values: ['LAST_30_DAYS', 'BR'], value: 0 }, { dimension_values: ['LAST_30_DAYS', 'PT'], value: 'unknown' }])).execute({ operation: 'audience.insights' });
    expect(r.data.items.map((i: Json) => i.value)).toEqual([0, null]); expect(r.data.partial).toBe(true);
    expect(r.data.items[0].providerTimeframe).toBe('LAST_30_DAYS');
    const label = await demoAdapter(demo([{ dimension_values: [FAKE_TOKEN], value: 3 }], ['country'])).execute({ operation: 'audience.insights' });
    expect(JSON.stringify(label)).not.toContain(FAKE_TOKEN);
  });
  test('wrong metrics, periods, dimensions, timeframe, duplicate categories and excess rows fail closed', async () => {
    const row = { dimension_values: ['THIS_MONTH', 'BR'], value: 1 };
    for (const body of [demo([row], undefined, { name: 'reach' }), demo([row], undefined, { period: 'day' }), demo([row], ['timeframe', 'city']), demo([{ ...row, dimension_values: ['THIS_WEEK', 'BR'] }]), demo([row, row]), demo([{ ...row, value: -1 }]), demo([{ ...row, value: 0.5 }]), demo([{ ...row, dimension_values: ['THIS_MONTH'] }]), demo(Array.from({ length: 46 }, (_, i) => ({ dimension_values: ['THIS_MONTH', String(i)], value: 0 })))]) {
      await expect(demoAdapter(body).execute({ operation: 'audience.insights' })).rejects.toMatchObject({ code: 'PROVIDER_RESPONSE_INVALID' });
    }
  });
  test('permission and auth errors never become empty demographics', async () => {
    for (const [code, expected] of [[190, 'AUTH_EXPIRED'], [200, 'PROVIDER_PERMISSION_DENIED']] as const) await expect(demoAdapter({ error: { code, message: FAKE_TOKEN } }, 400).execute({ operation: 'audience.insights' })).rejects.toMatchObject({ code: expected });
  });
});
describe('publication-window analysis', () => {
  test('filters exact publication boundaries and counts missing dates without claiming full coverage', async () => {
    const { since, until } = range();
    const rows = [post(POST_ID, since + 'T00:00:00Z'), post('18000000000000002', until + 'T00:00:00Z'), post('18000000000000003', date(20) + 'T00:00:00Z'), post('18000000000000004', 'unknown')];
    const r = await feedAdapter(rows).execute({ operation: 'media.recent', since, until, limit: 4 });
    expect(r.data.items).toHaveLength(2); expect(r.data.coverage).toMatchObject({ scanned: 4, matched: 2, outsideWindow: 1, unclassified: 1, representsWholeWindow: false });
    expect(r.data.pagination.nextCommand).toContain(`media recent --since ${since} --until ${until}`);
    expect(r.data.partial).toBe(true); expect(r.provenance.requests).toBe(2);
  });
  test('an empty filtered page retains a next cursor and does not request insights', async () => {
    let insights = 0;
    const r = await feedAdapter([post(POST_ID, date(20) + 'T00:00:00Z')], u => { if (u.pathname.endsWith('/insights')) insights++; return fixture(u); }).execute({ operation: 'analytics.recent', ...range() });
    expect(r.data.items).toEqual([]); expect(r.data.coverage.hasMore).toBe(true); expect(insights).toBe(0);
    expect(r.data.pagination.nextCommand).toContain('analytics recent');
  });
  test('four posts use 18 GETs and preserve object-lifetime metrics separately from publication window', async () => {
    const posts = [0, 1, 2, 3].map(i => post(String(1800000000 + i)));
    const r = await feedAdapter(posts, u => {
      const owned = posts.find(p => u.pathname.endsWith('/' + p.id));
      return owned ? json(owned) : fixture(u);
    }).execute({ operation: 'analytics.recent', ...range(), limit: 4 });
    expect(r.data.items).toHaveLength(4); expect(r.provenance.requests).toBe(18);
    expect(r.data.metricPeriod).toBe('provider_media_lifetime'); expect(r.data.rangeFilters).toBe('publication_timestamp_only');
    expect(r.data.items[0].insights.metrics.map((m: Json) => m.name)).toEqual(['views', 'reach', 'total_interactions']);
    expect(r.data.smallSample).toBe(true); expect(r.provenance.period).toBe('media_lifetime_for_publication_window');
  });
  test('duplicate posts and unexpected Stories fail; a foreign post never reaches its insights', async () => {
    for (const rows of [[post(), post()], [{ ...post(), media_product_type: 'STORY' }]]) await expect(feedAdapter(rows).execute({ operation: 'media.recent', ...range() })).rejects.toMatchObject({ code: 'PROVIDER_RESPONSE_INVALID' });
    let insightCalls = 0;
    await expect(feedAdapter([post()], u => {
      if (u.pathname.endsWith('/insights')) insightCalls++;
      return u.pathname.endsWith('/' + POST_ID) ? json({ ...post(), username: 'other' }) : fixture(u);
    }).execute({ operation: 'analytics.recent', ...range() })).rejects.toMatchObject({ code: 'MEDIA_NOT_OWNED' });
    expect(insightCalls).toBe(0);
  });
  test('wrong-period insights abort; missing metrics are partial; retries cannot exceed the shared budget', async () => {
    await expect(feedAdapter([post()], u => u.pathname.endsWith('/insights') ? json({ data: [{ name: u.searchParams.get('metric'), period: 'day', total_value: { value: 1 } }] }) : fixture(u)).execute({ operation: 'analytics.recent', ...range() })).rejects.toMatchObject({ code: 'PROVIDER_RESPONSE_INVALID' });
    const partial = await feedAdapter([post()], u => u.pathname.endsWith('/insights') ? json({ data: [] }) : fixture(u)).execute({ operation: 'analytics.recent', ...range() });
    expect(partial.data.partial).toBe(true); expect(partial.data.items[0].insights.metrics.every((m: Json) => m.value === null)).toBe(true);
    const posts = [0, 1, 2, 3].map(i => post(String(1800000000 + i))), attempts = new Map<string, number>(); let calls = 0;
    const a = new MetaReadAdapter(credential, async u => {
      calls++;
      if (u.pathname.endsWith('/media')) return json({ data: posts });
      const p = posts.find(p => u.pathname.endsWith('/' + p.id)); if (p) return json(p);
      if (u.pathname.endsWith('/insights')) { const n = attempts.get(u.href) ?? 0; attempts.set(u.href, n + 1); if (!n) return json({ error: { code: 4 } }, 429); }
      return fixture(u);
    }, async () => {});
    await expect(a.execute({ operation: 'analytics.recent', ...range(), limit: 4 })).rejects.toMatchObject({ code: 'BUDGET_EXCEEDED' }); expect(calls).toBe(20);
  });
});
describe('derived analysis and CLI', () => {
  test('account ratios preserve zero numerator, zero/missing denominator, and ratios over one without clamping', async () => {
    const { since, until } = range();
    for (const [reach, engaged, interactions, expected] of [[0, 0, 0, null], [10, 2, 25, 2.5], [10, 0, 0, 0], [null, 2, 3, null]]) {
      const b: BrokerClient = { health: fake.health, execute: async input => { const r = await fake.execute(input); for (const m of r.data.metrics) if (['reach', 'accounts_engaged', 'total_interactions'].includes(m.name)) { m.value = m.name === 'reach' ? reach : m.name === 'accounts_engaged' ? engaged : interactions; m.status = m.value === null ? 'unavailable' : 'available'; } return r; } };
      const r = await accountEngagement(b, since, until); const ratio = r.data.ratios.interactionsPerReachedAccount;
      expect(ratio.value).toBe(expected); expect(ratio.unit).toBe('ratio'); expect(ratio.officialMetaMetric).toBe(false);
      expect(r.provenance.synthetic).toBe(true); expect(r.data.range.since).toBe(since);
    }
  });
  test('own hashtags normalize Unicode, deduplicate per post and label reach sums as nonunique', async () => {
    const { since, until } = range();
    const r = await hashtagInsights(fake, since, until);
    expect(r.data.items).toHaveLength(2);
    const cafe = r.data.items.find((x: Json) => x.hashtag === 'café'); expect(cafe.posts).toBe(1);
    expect(cafe.views.knownSum).toBe(0); expect(cafe.sumOfPostReach.knownSum).toBe(2); expect(cafe.sumOfPostReach.uniqueAudience).toBe(false);
    expect(cafe.smallSample).toBe(true); expect(r.data.pagination.nextCommand).toContain('analytics hashtags');
    expect(JSON.stringify(r)).not.toContain('Fixture #'); expect(r.provenance.synthetic).toBe(true);
  });
  test('hashtag groups preserve unavailable values and posts without hashtags', async () => {
    const b: BrokerClient = { health: fake.health, execute: async input => { const r = await fake.execute(input); const original = r.data.items[0]; original.insights.metrics.find((m: Json) => m.name === 'reach').value = null; original.insights.metrics.find((m: Json) => m.name === 'reach').status = 'unavailable'; r.data.partial = false; const second = structuredClone(original); second.id = '18000000000000002'; second.insights.postId = second.id; second.caption = 'no tags'; r.data.items.push(second); return r; } };
    const r = await hashtagInsights(b, range().since, range().until);
    expect(r.data.items[0].sumOfPostReach.knownSum).toBeNull(); expect(r.data.postsWithoutHashtags).toBe(1); expect(r.data.partial).toBe(true);
  });
  test('derived analyses reject foreign windows, duplicate/malformed metrics, oversized pages and unsafe cursors', async () => {
    const { since, until } = range();
    const bad = (patch: (r: Json) => void): BrokerClient => ({ health: fake.health, execute: async input => { const r = await fake.execute(input); patch(r); return r; } });
    for (const patch of [(r: Json) => { r.data.range.since = date(10); }, (r: Json) => { r.data.metrics[0] = r.data.metrics[1]; }, (r: Json) => { r.data.metrics[0].value = -1; }]) await expect(accountEngagement(bad(patch), since, until)).rejects.toMatchObject({ code: 'PROVIDER_RESPONSE_INVALID' });
    for (const patch of [(r: Json) => { r.data.items.push(...r.data.items, ...r.data.items, ...r.data.items); }, (r: Json) => { r.data.items[0].insights.postId = '9999999999'; }, (r: Json) => { r.data.pagination.nextCursor = "';bad"; }, (r: Json) => { r.data.items[0].insights.metrics[0].period = 'day'; }]) await expect(hashtagInsights(bad(patch), since, until)).rejects.toMatchObject({ code: 'PROVIDER_RESPONSE_INVALID' });
  });
  test('bad dimensions/ranges/limits fail before identity and denied operations never read a secret', async () => {
    let identities = 0, touched = 0;
    for (const input of [{ operation: 'audience.insights', audience: 'reached' }, { operation: 'audience.insights', audience: null }, { operation: 'audience.insights', timeframe: 'last_90_days' }, { operation: 'audience.insights', ...range() }, { operation: 'audience.insights', after: 'cursor' }, { operation: 'media.recent' }, { operation: 'analytics.recent', ...range(), limit: 5 }]) await expect(executeInstagramRead(input as Invocation, ports({ identity: async () => { identities++; throw new Error('not reached'); } }))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    expect(identities).toBe(0);
    for (const input of nativeInputs()) await expect(executeInstagramRead(input, ports({ allowed: async () => false, resolveSecret: async () => { touched++; return credential; }, http: async () => { touched++; return json({}); } }))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
    expect(touched).toBe(0);
  });
  test('five real CLI paths and their help work; invalid arguments keep JSON and exit 2', async () => {
    const { since, until } = range();
    for (const args of [['audience', 'insights'], ...['media.recent', 'analytics.recent', 'analytics.hashtags', 'analytics.engagement'].map(op => [...op.split('.'), '--since', since, '--until', until])]) {
      const out: string[] = []; expect(await runCli([...args, '--json'], fake, s => out.push(s))).toBe(0); expect(JSON.parse(out.join('')).success).toBe(true);
      const help: string[] = []; expect(await runCli([...args, '--help'], fake, s => help.push(s))).toBe(0); for (const word of ['USE', 'LIMITES', 'ON ERROR', 'FONTES']) expect(help.join('')).toContain(word);
    }
    for (const args of [['audience', 'insights', '--breakdown', 'user'], ['analytics', 'recent', '--since', since, '--until', until, '--limit', '5'], ['analytics', 'engagement'], ['analytics', 'hashtags', '--since', since, '--until', until, '--after', '$(bad)']]) {
      const out: string[] = []; expect(await runCli([...args, '--json'], fake, s => out.push(s))).toBe(2); expect(JSON.parse(out.join('')).success).toBe(false);
    }
  });
  test('new broker operations require advertised support and the requested period/dimension', async () => {
    for (const input of nativeInputs()) {
      const result = await new MetaReadAdapter(credential, async u => analysisFixture(u)).execute(input);
      let reads = 0;
      const client = (advertise: boolean, response: Json) => new RaviBrokerClient(async args => {
        if (args.includes('--help')) return { exitCode: 0, stdout: '--params-json ' + (advertise ? input.operation : 'profile') };
        if (args.includes('--params-json')) reads++;
        const data = args.includes('--params-json') ? { result: response } : args.includes('whoami') ? { contextId: 'fixture', agentId: 'fixture', status: 'active' } : args.includes('check') ? { allowed: true } : { connection: { provider: 'instagram', connection: 'thiago-v2', scopes: ['read'], status: 'active' } };
        return { exitCode: 0, stdout: JSON.stringify(data) };
      });
      await expect(client(false, result).execute(input)).rejects.toMatchObject({ code: 'BROKER_OPERATION_UNAVAILABLE' }); expect(reads).toBe(0);
      expect((await client(true, result).execute(input)).provenance.account).toBe(USERNAME);
      const bad = structuredClone(result); if (input.operation === 'audience.insights') bad.data.breakdown = 'age'; else bad.data.range.until = date(0);
      await expect(client(true, bad).execute(input)).rejects.toMatchObject({ code: 'BROKER_RESPONSE_INVALID' });
    }
  });
});
