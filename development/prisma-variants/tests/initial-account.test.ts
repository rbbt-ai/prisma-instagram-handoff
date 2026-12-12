import { expect, test } from 'bun:test';
import { MetaReadAdapter } from '../src/meta-read.ts';
import { credential, fixture, json, FakeBroker } from './fixtures.ts';
import { ACCOUNT_ID, type Invocation } from '../src/contract.ts';
import { runCli } from '../src/cli.ts';
import { executeInstagramRead } from '../src/broker-action.ts';
import { ports } from './fixtures.ts';

test('new account with an empty feed retains verified identity and an empty collection', async()=>{
 const result=await new MetaReadAdapter(credential,async url=>url.pathname.endsWith('/media')?json({data:[]}):fixture(url)).execute({operation:'feed'});
 expect(result.provenance.accountId).toBe(ACCOUNT_ID);
 expect(result.provenance.requests).toBe(2);
 expect(result.data.items).toEqual([]);
 expect(result.data.pagination).toMatchObject({returned:0,limit:3,hasMore:false,nextCursor:null,nextCommand:null});
});
test('initial feed defaults to three and the next page preserves its supplied cursor',async()=>{
 const requests:URL[]=[];
 const broker=new FakeBroker({http:async url=>{requests.push(url);return fixture(url);}});
 const output:string[]=[];expect(await runCli(['feed','--json'],broker,s=>output.push(s))).toBe(0);
 expect(requests.at(-1)?.searchParams.get('limit')).toBe('3');
 const first=JSON.parse(output[0]!);requests.length=0;
 expect(await runCli(['feed','--after',first.data.pagination.nextCursor,'--json'],broker,()=>{})).toBe(0);
 expect(requests.at(-1)?.searchParams.get('after')).toBe('CURSOR_TWO');
});
test('comments, insights and arbitrary resource inputs cannot reach credentials',async()=>{
 let secrets=0;
 for(const input of [{operation:'post.comments',postId:'18000000000000001'},{operation:'post.insights'},{operation:'profile',pageId:'676784462179945'},{operation:'feed',accountId:'17841456506450612'}]){
  await expect(executeInstagramRead(input as Invocation,ports({resolveSecret:async()=>{secrets++;return credential;}}))).rejects.toMatchObject({code:'INVALID_ARGUMENT'});
 }
 expect(secrets).toBe(0);
});
