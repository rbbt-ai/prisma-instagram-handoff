import { expect, test } from 'bun:test';
import { MetaReadAdapter } from '../src/meta-read.ts';
import { executeInstagramRead } from '../src/broker-action.ts';
import { ACCOUNT_ID, USERNAME, type Invocation } from '../src/contract.ts';
import { credential, ports, fixture, json } from './fixtures.ts';

test('Prisma never falls back to Thiago or X-One identities', async () => {
  for (const [id, username] of [['17841400981750090', 'thiago_freire'], ['17841414058874422', 'xonebrasil'], ['17841456506450612', 'rbbtlab']]) {
    let calls = 0;
    const adapter = new MetaReadAdapter(credential, async () => { calls++; return json({ id, username }); });
    await expect(adapter.execute({ operation: 'feed' })).rejects.toMatchObject({ code: 'ACCOUNT_MISMATCH' });
    expect(calls).toBe(1);
  }
  expect(ACCOUNT_ID).toBe('17841420137586049'); expect(USERNAME).toBe('prisma.rbbt');
});

test('Stories, ads and arbitrary connection inputs are rejected before secret access', async () => {
  let reads = 0;
  for (const input of [{ operation: 'stories.list' }, { operation: 'campaigns' }, { operation: 'profile', connection: 'thiago-v2' }]) {
    await expect(executeInstagramRead(input as Invocation, ports({ resolveSecret: async () => { reads++; return credential; } }))).rejects.toMatchObject({ code: 'INVALID_ARGUMENT' });
  }
  expect(reads).toBe(0);
});

test('unbounded provider bodies are rejected', async () => {
  for (const response of [new Response('{}', { headers: { 'content-length': '2000001' } }), new Response(JSON.stringify({ value: 'x'.repeat(2_000_001) }))]) {
    await expect(new MetaReadAdapter(credential, async () => response).execute({ operation: 'profile' })).rejects.toMatchObject({ code: 'PROVIDER_RESPONSE_INVALID' });
  }
});

test('pagination commands remain bound to the Prisma app', async () => {
  const result = await new MetaReadAdapter(credential, async url => fixture(url)).execute({ operation: 'feed', limit: 1 });
  expect(result.data.pagination.nextCommand).toStartWith('ravi instagram-prisma feed');
  expect(JSON.stringify(result)).not.toContain('thiago-v2');
});
