import { describe, expect, test } from 'bun:test';
import { MetaReadAdapter } from '../src/meta-read.ts';
import { MetaReadAdapter as NativeAdapter } from '../../../runtime-extension/src/credentials/providers/instagram-thiago-v2/meta-read.ts';
import { credential, fixture, json, POST_ID, FAKE_TOKEN } from './fixtures.ts';

const ids = ['18000000000000011','18000000000000012','18000000000000013','18000000000000014'];
const children = () => ids.map(id => ({ id, media_type: 'IMAGE', timestamp: '2026-05-28T20:00:00+0000', media_url: 'https://cdn.example.test/a' }));
const input = (limit = 3, after?: string) => ({ operation: 'media.children' as const, postId: POST_ID, limit, ...(after ? { after } : {}) });
const local = (patch: Record<string, unknown> = {}) => 'RSC1_' + Buffer.from(JSON.stringify({ p: POST_ID, l: 3, a: null, o: 3, h: 'a'.repeat(64), ...patch })).toString('base64url');

for (const [name, Adapter] of [['app',MetaReadAdapter],['native',NativeAdapter]] as const) describe(`${name} bounded carousel pagination`, () => {
  function reader(body: any = { data: children() }, change?: (u: URL) => Response) {
    const calls: URL[] = [];
    const run = async (limit = 3, after?: string) => new Adapter(credential, async (u, init) => {
      calls.push(u); expect(init.method).toBe('GET'); expect(u.href).not.toContain(FAKE_TOKEN);
      return change ? change(u) : u.pathname.endsWith('/children') ? json(body) : fixture(u);
    }).execute(input(limit, after));
    return {run,calls};
  }
  test('four provider rows become 3 + 1 across fresh instances with no loss or duplicate', async () => {
    const r=reader(), first=await r.run();
    expect(first.data.items.map((i:any)=>i.id)).toEqual(ids.slice(0,3));
    const cursor=first.data.pagination.nextCursor;
    expect(cursor).toStartWith('RSC1_'); expect(cursor.length).toBeLessThanOrEqual(2048);
    expect(first.data.pagination.hasMore).toBe(true);
    expect(first.data.pagination.returned).toBe(3);
    const second=await r.run(3,cursor);
    expect(second.data.items.map((i:any)=>i.id)).toEqual(ids.slice(3));
    expect(second.data.pagination).toMatchObject({hasMore:false,nextCursor:null,nextCommand:null,returned:1});
    expect(first.provenance.requests).toBe(3); expect(second.provenance.requests).toBe(3);
    expect(r.calls.filter(u=>u.pathname.endsWith('/children')).every(u=>u.searchParams.get('limit')==='3'&&!u.searchParams.has('after'))).toBe(true);
  });
  test('limit one advances through all four rows and accepts a different output limit', async () => {
    const r=reader(); let cursor: string|undefined; const seen:string[]=[];
    for(let n=0;n<4;n++){const page=await r.run(1,cursor);seen.push(...page.data.items.map((i:any)=>i.id));cursor=page.data.pagination.nextCursor??undefined;expect(page.data.pagination.hasMore).toBe(n<3);}
    expect(seen).toEqual(ids);
    const first=await r.run(3);expect((await r.run(1,first.data.pagination.nextCursor)).data.items).toHaveLength(1);
  });
  test('finishes buffered rows before advancing the real provider cursor', async () => {
    const r=reader(null,u=>u.pathname.endsWith('/children') ? json(u.searchParams.get('after')==='NEXT' ? {data:[{id:'18000000000000015',media_type:'VIDEO'}]} : {data:children(),paging:{next:'https://provider.invalid/',cursors:{after:'NEXT'}}}) : fixture(u));
    const one=await r.run(),two=await r.run(3,one.data.pagination.nextCursor);
    expect(two.data.items.map((i:any)=>i.id)).toEqual([ids[3]]);expect(two.data.pagination.nextCursor).toBe('NEXT');
    const three=await r.run(3,two.data.pagination.nextCursor);expect(three.data.items[0].id).toBe('18000000000000015');
    expect(r.calls.filter(u=>u.pathname.endsWith('/children')).map(u=>u.searchParams.get('after'))).toEqual([null,null,'NEXT']);
  });
  test('refetches the same provider page and limit when a raw cursor was supplied', async () => {
    const r=reader(),one=await r.run(3,'PREV');await r.run(2,one.data.pagination.nextCursor);
    expect(r.calls.filter(u=>u.pathname.endsWith('/children')).map(u=>[u.searchParams.get('after'),u.searchParams.get('limit')])).toEqual([['PREV','3'],['PREV','3']]);
  });
  test('changed row identity, order or format invalidates continuation; rotating media URLs do not', async () => {
    const one=await reader().run();
    for(const data of [children().reverse(),children().slice(1),children().map((p,i)=>i===0?{...p,media_type:'VIDEO'}:p)])
      await expect(reader({data}).run(3,one.data.pagination.nextCursor)).rejects.toMatchObject({code:'CHILDREN_CURSOR_STALE'});
    expect((await reader({data:children().map(p=>({...p,media_url:'https://cdn.example.test/rotated'}))}).run(3,one.data.pagination.nextCursor)).data.items).toHaveLength(1);
  });
  test('malformed or cross-album local cursors fail before any network request', async () => {
    for(const after of ['RSC1_bad',local({p:'18000000000000099'}),local({o:0}),local({o:50}),local({o:1.5}),local({l:51}),local({a:'https://private.invalid'}),local({h:'bad'}),local({extra:true})]) {
      const r=reader();await expect(r.run(3,after)).rejects.toMatchObject({code:'INVALID_ARGUMENT'});expect(r.calls).toHaveLength(0);
    }
  });
  test('validates every row including the hidden suffix and retains the hard bound of 50', async () => {
    for(const data of [[...children().slice(0,3),{id:ids[0],media_type:'IMAGE'}],[...children().slice(0,3),{id:'bad',media_type:'IMAGE'}],Array.from({length:51},(_,n)=>({id:String(18000000000000000n+BigInt(n)),media_type:'IMAGE'}))])
      await expect(reader({data}).run()).rejects.toMatchObject({code:'PROVIDER_RESPONSE_INVALID'});
  });
  test('continues empty provider pages but rejects absent or nonadvancing cursors', async () => {
    expect((await reader({data:[],paging:{next:'https://provider.invalid',cursors:{after:'NEXT'}}}).run()).data.pagination.nextCursor).toBe('NEXT');
    for(const paging of [{next:'x'},{next:'x',cursors:{after:'PREV'}},{next:'x',cursors:{after:FAKE_TOKEN}}])
      await expect(reader({data:children(),paging}).run(3,'PREV')).rejects.toMatchObject({code:'PROVIDER_CURSOR_INVALID'});
  });
  test('rechecks ownership when continuing and never leaks credentials into cursors', async () => {
    const one=await reader().run();expect(one.data.pagination.nextCursor).not.toContain(FAKE_TOKEN);
    const r=reader(null,u=>u.pathname.endsWith(`/${POST_ID}`)?json({id:POST_ID,username:'other',media_type:'CAROUSEL_ALBUM'}):fixture(u));
    await expect(r.run(3,one.data.pagination.nextCursor)).rejects.toMatchObject({code:'MEDIA_NOT_OWNED'});
    expect(r.calls.filter(u=>u.pathname.endsWith('/children'))).toHaveLength(0);
  });
  test('accepts 50 rows with a bounded continuation and refuses oversized continuation tokens', async () => {
    const data=Array.from({length:50},(_,n)=>({id:String(18000000000000000n+BigInt(n)),media_type:'IMAGE'}));
    const r=reader({data}),page=await r.run(49);
    expect(page.data.items).toHaveLength(49);
    expect((await r.run(49,page.data.pagination.nextCursor)).data.items).toHaveLength(1);
    await expect(reader().run(3,'A'.repeat(2048))).rejects.toMatchObject({code:'PROVIDER_CURSOR_INVALID'});
  });
});
