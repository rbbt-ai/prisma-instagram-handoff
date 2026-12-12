import { describe, expect, test } from 'bun:test';
import { ACCOUNT_ID, USERNAME, failure, validateInvocation, type Invocation } from '../src/contract.ts';
import { MetaReadAdapter, STORY_METRICS } from '../src/meta-read.ts';
import { executeInstagramRead } from '../src/broker-action.ts';
import { runCli } from '../src/cli.ts';
import { RaviBrokerClient } from '../src/ravi-port.ts';
import { STORY_ID, POST_ID, FAKE_TOKEN, credential, fixture, json, ports, FakeBroker } from './fixtures.ts';

describe('Stories reads', () => {
  test('lists image and video Stories with fixed-account GET, safe URLs and cursor', async () => {
    const result = await new MetaReadAdapter(credential, async (u, init) => {
      expect(init.method).toBe('GET'); expect(u.hostname).toBe('graph.facebook.com');
      expect(u.href).not.toContain(FAKE_TOKEN);
      if (!u.pathname.endsWith('/stories')) return fixture(u);
      expect(u.pathname).toEndWith(`/${ACCOUNT_ID}/stories`);
      expect(u.searchParams.get('limit')).toBe('2'); expect(u.searchParams.get('after')).toBe('STORIES_PREVIOUS');
      expect(u.searchParams.get('fields')).not.toMatch(/like_count|comments_count|caption/);
      return json({ data: ['IMAGE', 'VIDEO'].map(media_type => ({ id: STORY_ID, username: USERNAME, media_type, media_product_type: 'STORY', timestamp: '2026-10-29T20:00:00Z', media_url: 'https://cdn.example.test/story', thumbnail_url: `https://example.test/?access_token=${FAKE_TOKEN}` })), paging: { next: `https://graph.facebook.com/?access_token=${FAKE_TOKEN}`, cursors: { after: 'STORIES_NEXT' } } });
    }).execute({ operation: 'stories.list', limit: 2, after: 'STORIES_PREVIOUS' });
    expect(result.data.items.map((i: any) => i.type)).toEqual(['IMAGE', 'VIDEO']);
    expect(result.data.items[0].thumbnailUrl).toBeNull(); expect(result.data.items[0].mediaUrl).toStartWith('https:');
    expect(result.data.pagination.nextCommand).toContain("stories list --limit 2 --after 'STORIES_NEXT'");
    expect(result.data.historicalArchive).toBe(false); expect(result.provenance.requests).toBe(2);
    expect(JSON.stringify(result)).not.toContain(FAKE_TOKEN); expect(JSON.stringify(result)).not.toContain('access_token');
  });
  test('empty active list succeeds without manufacturing historical data', async () => {
    const result = await new MetaReadAdapter(credential, async u => u.pathname.endsWith('/stories') ? json({ data: [] }) : fixture(u)).execute({ operation: 'stories.list' });
    expect(result.data.items).toEqual([]); expect(result.data.pagination.hasMore).toBe(false);
    expect(result.data.availability).toBe('active_at_collection');
  });
  test('foreign, malformed and non-Story list items fail closed', async () => {
    for (const patch of [{ username: 'other' }, { id: '../media' }, { media_type: 'CAROUSEL_ALBUM' }, { media_product_type: 'FEED' }]) {
      const a = new MetaReadAdapter(credential, async u => u.pathname.endsWith('/stories') ? json({ data: [{ id: STORY_ID, username: USERNAME, media_type: 'IMAGE', media_product_type: 'STORY', ...patch }] }) : fixture(u));
      await expect(a.execute({ operation: 'stories.list' })).rejects.toBeDefined();
    }
  });
  test('list collection and pagination use existing bounds', async () => {
    for (const response of [{ data: {} }, { data: [], paging: { next: 'x' } }, { data: [], paging: { next: 'x', cursors: { after: "';echo bad" } } }]) {
      const a = new MetaReadAdapter(credential, async u => u.pathname.endsWith('/stories') ? json(response) : fixture(u));
      await expect(a.execute({ operation: 'stories.list' })).rejects.toBeDefined();
    }
  });
  test('insights retain real zero, unavailable and per-metric period', async () => {
    const result = await new MetaReadAdapter(credential, async u => {
      if (!u.pathname.endsWith('/insights')) return fixture(u);
      expect(u.searchParams.get('period')).toBe('lifetime');
      const name = u.searchParams.get('metric');
      if (name === 'shares') return json({ error: { code: 100, message: FAKE_TOKEN } }, 400);
      return json({ data: [{ name, period: 'lifetime', values: [{ value: name === 'views' ? 0 : name === 'replies' ? null : 4 }] }] });
    }).execute({ operation: 'stories.insights', storyId: STORY_ID });
    expect(result.data.metrics).toHaveLength(8); expect(result.data.metrics.map((m: any) => m.name)).toEqual([...STORY_METRICS]);
    expect(result.data.metrics.find((m: any) => m.name === 'views').value).toBe(0);
    expect(result.data.metrics.find((m: any) => m.name === 'replies').value).toBeNull();
    expect(result.data.metrics.find((m: any) => m.name === 'shares').reason).toBe('provider_rejected_or_unavailable');
    expect(result.data.partial).toBe(true); expect(result.provenance.period).toBe('provider_media_lifetime');
    expect(result.provenance.requests).toBe(10); expect(JSON.stringify(result)).not.toContain(FAKE_TOKEN);
  });
  test('other account and feed media stop before any insight request', async () => {
    for (const patch of [{ username: 'other' }, { media_product_type: 'FEED' }]) {
      let insights = 0;
      const a = new MetaReadAdapter(credential, async u => {
        if (u.pathname.endsWith('/insights')) insights++;
        return u.pathname.endsWith(`/${STORY_ID}`) ? json({ id: STORY_ID, username: USERNAME, media_type: 'VIDEO', media_product_type: 'STORY', ...patch }) : fixture(u);
      });
      await expect(a.execute({ operation: 'stories.insights', storyId: STORY_ID })).rejects.toBeDefined(); expect(insights).toBe(0);
    }
    await expect(new MetaReadAdapter(credential, async u => fixture(u)).execute({ operation: 'post.insights', postId: STORY_ID })).rejects.toMatchObject({ code: 'UNSUPPORTED_MEDIA_TYPE' });
  });
  test('unavailable Story is actionable without asserting expiry or leaking provider text', async () => {
    const a = new MetaReadAdapter(credential, async u => u.pathname.endsWith(`/${STORY_ID}`) ? json({ error: { code: 100, message: FAKE_TOKEN } }, 400) : fixture(u));
    try { await a.execute({ operation: 'stories.insights', storyId: STORY_ID }); throw new Error('expected'); }
    catch (e) { expect(e).toMatchObject({ code: 'STORY_UNAVAILABLE' }); expect(JSON.stringify(failure(e, 'stories.insights'))).not.toContain(FAKE_TOKEN); }
  });
  test('auth, permission and rate errors are fatal, never converted to missing metrics', async () => {
    for (const [code, status, expected, count] of [[190, 400, 'AUTH_EXPIRED', 1], [200, 403, 'PROVIDER_PERMISSION_DENIED', 1], [4, 429, 'RATE_OR_SERVICE_LIMIT', 2]] as const) {
      let metrics = 0;
      const a = new MetaReadAdapter(credential, async u => u.pathname.endsWith('/insights') ? (metrics++, json({ error: { code, message: FAKE_TOKEN } }, status)) : fixture(u), async () => {});
      await expect(a.execute({ operation: 'stories.insights', storyId: STORY_ID })).rejects.toMatchObject({ code: expected }); expect(metrics).toBe(count);
    }
  });
  test('separate Story ID and list arguments fail before identity or secret access', async () => {
    let identities = 0;
    for (const input of [{ operation: 'stories.insights' }, { operation: 'stories.insights', postId: POST_ID }, { operation: 'stories.insights', storyId: '../secret' }, { operation: 'stories.insights', storyId: STORY_ID, limit: 2 }, { operation: 'stories.list', storyId: STORY_ID }, { operation: 'stories.list', limit: 51 }, { operation: 'stories.list', after: '$(cmd)' }, { operation: 'profile', storyId: STORY_ID }]) {
      await expect(executeInstagramRead(input as Invocation, ports({ identity: async () => { identities++; return { contextId: 'f', agentId: 'f' }; } }))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
    }
    expect(identities).toBe(0);
    expect(() => validateInvocation({ operation: 'stories.list', limit: 50 })).not.toThrow();
  });
  test('denied Story reads never resolve credentials or call HTTP', async () => {
    for (const input of [{ operation: 'stories.list' }, { operation: 'stories.insights', storyId: STORY_ID }] as Invocation[]) {
      let touched = 0;
      await expect(executeInstagramRead(input, ports({ allowed: async () => false, resolveSecret: async () => { touched++; return credential; }, http: async () => { touched++; return json({}); } }))).rejects.toMatchObject({ code: 'PERMISSION_DENIED' });
      expect(touched).toBe(0);
    }
  });
  test('CLI exposes JSON, full help, validation and sanitized failures for both commands', async () => {
    for (const args of [['stories', 'list', '--limit', '1'], ['stories', 'insights', STORY_ID]]) {
      const out: string[] = []; expect(await runCli([...args, '--json'], new FakeBroker(), s => out.push(s))).toBe(0);
      expect(out).toHaveLength(1); expect(JSON.parse(out[0]!).provenance.synthetic).toBe(true);
      const help: string[] = []; expect(await runCli([...args, '--help'], new FakeBroker(), s => help.push(s))).toBe(0);
      for (const section of ['USE', 'EXAMPLES', 'ON ERROR', 'FONTES', 'LIMITES']) expect(help.join('')).toContain(section);
    }
    for (const args of [['stories', 'insights'], ['stories', 'insights', 'bad'], ['stories', 'list', '--limit', '0'], ['stories', 'list', '--account', 'other']]) {
      const out: string[] = []; expect(await runCli([...args, '--json'], new FakeBroker(), s => out.push(s))).toBe(2);
      expect(out).toHaveLength(1); expect(JSON.parse(out[0]!).error.code).toBe('INVALID_ARGUMENT');
    }
  });
  test('old native broker is detected before requesting a credential read', async () => {
    let executed = false;
    const client = new RaviBrokerClient(async args => {
      if (args.includes('--help')) return { exitCode: 0, stdout: '--params-json profile feed' };
      if (args.includes('--params-json')) executed = true;
      const data = args.includes('whoami') ? { contextId: 'f', agentId: 'f', status: 'active' } : args.includes('check') ? { allowed: true } : { connection: { provider: 'instagram', connection: 'thiago-v2', scopes: ['read'], status: 'active' } };
      return { exitCode: 0, stdout: JSON.stringify(data) };
    });
    await expect(client.execute({ operation: 'stories.list' })).rejects.toMatchObject({ code: 'BROKER_OPERATION_UNAVAILABLE' }); expect(executed).toBe(false);
  });
});
