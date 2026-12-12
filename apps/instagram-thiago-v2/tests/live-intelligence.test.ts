import { expect,test } from 'bun:test';
import { validateIntelligence } from './live-intelligence.ts';
import { runCli } from '../src/cli.ts';
import { FakeBroker,analysisFixture,json,FAKE_TOKEN } from './fixtures.ts';
import { ACCOUNT_ID,APP_ID,type Json } from '../src/contract.ts';
import type { CommandRunner } from '../src/ravi-port.ts';
const day=(n:number)=>new Date(Date.now()-n*86400000).toISOString().slice(0,10);
const options=()=>({since:day(8),until:day(1)});
function fixture(change:(op:string,e:Json,args:string[])=>void=()=>{}){
 const calls:string[][]=[];
 const broker=new FakeBroker({http:async url=>{
  if(url.pathname.endsWith(`/${ACCOUNT_ID}/insights`)&&!url.searchParams.get('metric')?.endsWith('_demographics')&&url.searchParams.get('metric')!=='follows_and_unfollows')return json({data:[{name:url.searchParams.get('metric'),period:'day',total_value:{value:10}}]});
  const response=analysisFixture(url);if(url.pathname.endsWith('/media')&&url.searchParams.has('after')){const body=await response.json() as Json;delete body.paging;return json(body);}return response;
 }});
 const realify=(p:Json)=>{p.provider='meta';p.synthetic=false;if(p.components)for(const v of Object.values(p.components))realify(v as Json);};
 const run:CommandRunner=async args=>{calls.push(args);const output:string[]=[];const exitCode=await runCli(args.slice(1),broker,x=>output.push(x));const e=JSON.parse(output[0]!);if(e.provenance)realify(e.provenance);change(e.op,e,args);return {exitCode,stdout:JSON.stringify({ok:exitCode===0,callerContextId:'PRIVATE_PARENT',childContextId:'PRIVATE_CHILD',result:e})};};
 return {run,calls};
}
test('intelligence harness covers twelve configured operations through alias and keeps only metadata',async()=>{
 const f=fixture(),progress:Json[]=[];const r=await validateIntelligence({...options(),progress:r=>progress.push(r)},f.run);
 expect(r.failureCode).toBeUndefined();expect(r.pending).toEqual([]);expect(r.passed).toBe(true);expect(r.operationCoverage).toHaveLength(12);expect(r.checks).toHaveLength(13);expect(f.calls.every(a=>a[0]===APP_ID&&a.at(-1)==='--json')).toBe(true);expect(f.calls.some(a=>['stories','history','credentials'].includes(a[1]!))).toBe(false);expect(progress.length).toBeGreaterThan(12);
 for(const privateValue of [FAKE_TOKEN,'Fixture #','ANALYSIS_NEXT','PRIVATE_PARENT','PRIVATE_CHILD','18438382033187041','https://cdn.example.test','BR'])expect(JSON.stringify({r,progress})).not.toContain(privateValue);
});
test('invalid dates stop before calls; raw errors and provider text stay out of reports',async()=>{
 const f=fixture();const invalid=await validateIntelligence({since:'2020-01-01',until:day(1)},f.run);expect(invalid.failureCode).toBe('INVALID_ARGUMENT');expect(f.calls).toHaveLength(0);
 const bad=await validateIntelligence(options(),async()=>({exitCode:1,stdout:'PRIVATE_RAW'}));expect(bad.failureCode).toBe('INVALID_ROUTER_JSON');expect(JSON.stringify(bad)).not.toContain('PRIVATE_RAW');
 const denied=await validateIntelligence(options(),async()=>({exitCode:3,stdout:JSON.stringify({ok:false,error:{code:'PERMISSION_DENIED',message:'PRIVATE_MESSAGE'}})}));expect(denied.failureCode).toBe('PERMISSION_DENIED');expect(JSON.stringify(denied)).not.toContain('PRIVATE_MESSAGE');
});
test('synthetic, foreign and stale origin cannot count as real validation',async()=>{
 for(const change of [(p:Json)=>p.synthetic=true,(p:Json)=>p.accountId='999999999',(p:Json)=>p.collectionStartedAt='2020-01-01T00:00:00Z']){const f=fixture((_op,e)=>change(e.provenance));const r=await validateIntelligence(options(),f.run);expect(r.failureCode).toBe('PROVENANCE_INVALID');expect(r.passed).toBe(false);expect(f.calls).toHaveLength(1);}
});
test('empty publication page skips targeted operations and remains pending',async()=>{
 const f=fixture((op,e)=>{if(op==='media.recent'){e.data.items=[];e.data.coverage.matched=0;e.data.coverage.outsideWindow=1;e.data.pagination.returned=0;}});const r=await validateIntelligence(options(),f.run);expect(r.failureCode).toBeUndefined();expect(r.passed).toBe(false);expect(r.operationCoverage).toHaveLength(10);expect(r.pending.some((p:Json)=>p.reason==='NO_CAROUSEL_IN_SAMPLE')).toBe(true);expect(f.calls.some(a=>a[1]==='media'&&['details','children'].includes(a[2]!))).toBe(false);
});
test('unavailable demographic data or insight metrics never become complete validation',async()=>{
 const f=fixture((op,e)=>{if(op==='audience.insights'){e.data.status='unavailable';e.data.items=[];e.data.partial=true;}if(op==='account.insights'){e.data.metrics[0].value=null;e.data.metrics[0].status='unavailable';}});const r=await validateIntelligence(options(),f.run);expect(r.failureCode).toBeUndefined();expect(r.passed).toBe(false);expect(r.operationCoverage).toHaveLength(12);expect(r.pending).toContainEqual({operation:'audience.insights',reason:'DEMOGRAPHY_NOT_FULLY_AVAILABLE'});expect(r.pending).toContainEqual({operation:'account.insights',reason:'METRICS_NOT_FULLY_AVAILABLE'});
});
test('bad cursor and repeated page cursors fail without invoking untrusted nextCommand',async()=>{
 for(const repeat of [false,true]){const f=fixture((op,e,args)=>{if(op==='media.recent'&&(!repeat||args.includes('--after'))){e.data.pagination.hasMore=true;e.data.coverage.hasMore=true;e.data.pagination.nextCursor=repeat?'ANALYSIS_NEXT':"x';bad";e.data.pagination.nextCommand='PRIVATE_UNTRUSTED_COMMAND';}});const r=await validateIntelligence(options(),f.run);expect(r.failureCode).toBe(repeat?'CURSOR_NOT_ADVANCING':'PAGINATION_INVALID');expect(f.calls.some(a=>a.join(' ').includes('PRIVATE_UNTRUSTED_COMMAND'))).toBe(false);}
});
test('incorrect ratios, metric periods and overview component origin fail closed',async()=>{
 const cases:[string,(e:Json)=>void,string][]=[['analytics.engagement',e=>e.data.ratios.interactionsPerReachedAccount.value=999,'RATIO_INVALID'],['account.insights',e=>e.data.metrics[0].period='lifetime','METRICS_INVALID'],['analytics.overview',e=>e.provenance.components.content.synthetic=true,'PROVENANCE_INVALID'],['analytics.overview',e=>e.data.periodsCombined=true,'PERIODS_INVALID'],['analytics.formats',e=>e.data.items[0].views.knownMean=999,'AGGREGATE_INVALID']];
 for(const [op,change,code]of cases){const f=fixture((name,e)=>{if(name===op)change(e);});const r=await validateIntelligence(options(),f.run);expect(r.passed).toBe(false);expect(r.failureCode).toBe(code);expect(r.checks.at(-1).passed).toBe(false);}
});
test('parent context reuse and wrong operation are rejected with sanitized evidence',async()=>{
 const f=fixture();const noChild:CommandRunner=async a=>{const r=await f.run(a),o=JSON.parse(r.stdout);o.childContextId=o.callerContextId;return {...r,stdout:JSON.stringify(o)};};expect((await validateIntelligence(options(),noChild)).failureCode).toBe('CHILD_CONTEXT_INVALID');
 const wrong=fixture((_op,e)=>e.op='profile');expect((await validateIntelligence(options(),wrong.run)).failureCode).toBe('RESULT_IDENTITY_INVALID');
});
