import { ACCOUNT_ID, PAGE_ID, USERNAME, type Json, type Invocation } from '../src/contract.ts';
import { executeInstagramRead, type BrokerPorts } from '../src/broker-action.ts';
import type { BrokerClient } from '../src/ravi-port.ts';
export const POST_ID = '18438382033187041';
export const STORY_ID = '18000000000000001';
export const FAKE_TOKEN = 'FIXTURE_ONLY_TOKEN_DO_NOT_USE';
export const credential = JSON.stringify({ accessToken: FAKE_TOKEN, accountId: ACCOUNT_ID, pageId: PAGE_ID, username: USERNAME });
export const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status });
export const profile = { id: ACCOUNT_ID, username: USERNAME, name: 'Fixture', followers_count: 0, media_count: 3 };
export function fixture(url: URL): Response {
  const path = url.pathname;
  if (path.endsWith(`/${ACCOUNT_ID}/insights`)) {
    const name = url.searchParams.get('metric');
    return json({ data: [{ name, period: 'day', total_value: name === 'follows_and_unfollows' ? { breakdowns: [{ dimension_keys: ['follow_type'], results: [{ dimension_values: ['FOLLOWS'], value: 0 }, { dimension_values: ['UNFOLLOWS'], value: 2 }] }] } : { value: 0 } }] });
  }
  if (path.endsWith('/children')) return json({ data: [{ id: '18000000000000002', media_type: 'IMAGE', media_url: 'https://cdn.example.test/child.jpg' }], paging: { next: `https://graph.facebook.com/?access_token=${FAKE_TOKEN}`, cursors: { after: 'CHILD_NEXT' } } });
  if (path.endsWith(`/${ACCOUNT_ID}`)) return json(profile);
  if (path.endsWith(`/${ACCOUNT_ID}/stories`)) return json({ data: [{ id: STORY_ID, username: USERNAME, media_type: 'IMAGE', media_product_type: 'STORY', timestamp: '2026-10-29T20:00:00Z', media_url: 'https://cdn.example.test/story.jpg' }], paging: { next: `https://graph.facebook.com/?access_token=${FAKE_TOKEN}`, cursors: { after: 'STORIES_NEXT' } } });
  if (path.endsWith(`/${STORY_ID}`)) return json({ id: STORY_ID, username: USERNAME, media_type: 'IMAGE', media_product_type: 'STORY' });
  if (path.endsWith(`/${ACCOUNT_ID}/media`)) return json({ data: [{ id: POST_ID, caption: 'Conteúdo fictício', media_type: 'CAROUSEL_ALBUM', timestamp: '2026-10-01T00:00:00Z' }], paging: { next: `https://graph.facebook.com/?access_token=${FAKE_TOKEN}`, cursors: { after: 'CURSOR_TWO' } } });
  if (path.endsWith(`/${POST_ID}`)) return json({ id: POST_ID, username: USERNAME, media_type: 'CAROUSEL_ALBUM' });
  if (path.endsWith('/comments')) return json({ data: [{ id: '1234567890', text: 'Comentário fictício', username: 'fixture', like_count: 0 }] });
  if (path.endsWith('/insights')) {
    const name = url.searchParams.get('metric');
    if (name === 'shares') return json({ error: { code: 100, message: FAKE_TOKEN } }, 400);
    return json({ data: [{ name, period: 'lifetime', total_value: { value: name === 'views' ? 0 : name === 'saved' ? 'unknown' : 2 } }] });
  }
  return json({ error: { code: 100 } }, 400);
}
export function ports(overrides: Partial<BrokerPorts> = {}): BrokerPorts {
  return { identity: async () => ({ contextId: 'fixture-context', agentId: 'fixture-agent' }), allowed: async () => true,
    policy: async () => ({ allowed: true, effect: 'read', approval: { required: false, satisfied: false } }),
    connection: async () => ({ provider: 'instagram', connection: 'thiago-v2', status: 'active', scopes: ['read'] }), resolveSecret: async () => credential, audit: async () => {}, http: async url => fixture(url), ...overrides };
}
export class FakeBroker implements BrokerClient {
  constructor(private options: Partial<BrokerPorts> = {}) {}
  async health(): Promise<Json> { return { ready: false, fixture: true, externalVerified: false }; }
  async execute(input: Invocation): Promise<Json> { const result = await executeInstagramRead(input, ports(this.options)); return { ...result, provenance: { ...result.provenance, provider: 'fixture', synthetic: true } }; }
}

// Expanded fixture for audience/content QA; all data and credentials are synthetic.
export function analysisFixture(url: URL): Response {
  const path = url.pathname, metric = url.searchParams.get('metric');
  if (path.endsWith(`/${ACCOUNT_ID}/insights`) && metric?.endsWith('_demographics')) {
    return json({ data: [{ name: metric, period: 'lifetime', total_value: { breakdowns: [{ dimension_keys: ['timeframe', url.searchParams.get('breakdown')], results: [{ dimension_values: [url.searchParams.get('timeframe')!.toUpperCase(), 'BR'], value: 0 }] }] } }] });
  }
  if (path.endsWith(`/${ACCOUNT_ID}/media`)) return json({ data: [{ id: POST_ID, caption: 'Fixture #Café #café #Teste', media_type: 'CAROUSEL_ALBUM', media_product_type: 'FEED', timestamp: new Date(Date.now() - 3 * 86400000).toISOString() }], paging: { next: 'https://example.test/paging', cursors: { after: 'ANALYSIS_NEXT' } } });
  return fixture(url);
}
