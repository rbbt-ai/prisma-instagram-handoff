import { expect, test } from 'bun:test';
import { rankInsights, compareFormats, consolidatedOverview, reportOptions } from '../src/reporting.ts';
import { runCli } from '../src/cli.ts';
import { AppError, type Json } from '../src/contract.ts';
import { FakeBroker, analysisFixture } from './fixtures.ts';
import type { BrokerClient } from '../src/ravi-port.ts';
const day = (n:number) => new Date(Date.now()-n*86400000).toISOString().slice(0,10);
const options = () => reportOptions(day(8),day(1),4);
const base = () => new FakeBroker({ http:async url=>analysisFixture(url) });
function varied(change:(r:Json)=>void=()=>{}): BrokerClient {
 const b=base();return {health:()=>b.health(),execute:async i=>{const r=await b.execute(i);if(i.operation==='analytics.recent'){
  const scores=[10,0,null,10];const first=r.data.items[0];r.data.items=scores.map((v,index)=>{const p=structuredClone(first);p.id=String(BigInt(p.id)+BigInt(index));p.type=index===2?'VIDEO':index===3?'IMAGE':'CAROUSEL_ALBUM';p.productType=index===2?'REELS':'FEED';p.likes=index;p.comments=0;p.insights.postId=p.id;for(const m of p.insights.metrics){m.value=v;m.status=v===null?'unavailable':'available';}return p;});r.data.coverage.scanned=4;r.data.coverage.matched=4;r.data.pagination.returned=4;
 }change(r);return r;}};
}
test('insight ranking orders zero/null and stable ties, preserves window/cursor, omits captions',async()=>{
 const r=await rankInsights(varied(),options(),'reach');expect(r.data.items.map((p:Json)=>p.score)).toEqual([10,10,0,null]);expect(r.data.items.map((p:Json)=>p.type)).toEqual(['CAROUSEL_ALBUM','IMAGE','CAROUSEL_ALBUM','VIDEO']);expect(r.data.partial).toBe(true);expect(r.data.unavailable).toBe(1);expect(r.data.pagination.nextCommand).toContain('--metric reach');expect(r.data.pagination.nextCommand).toContain('--since '+day(8));expect(JSON.stringify(r)).not.toContain('Fixture #');expect(r.provenance.period).toBe('media_lifetime_for_publication_window');
});
test('formats group Reels separately and keep denominators and nonunique reach',async()=>{
 const r=await compareFormats(varied(),options());const groups=r.data.items;expect(groups).toHaveLength(3);expect(groups[0].views).toEqual({knownSum:10,knownMean:5,availablePosts:2,unavailablePosts:0});expect(groups[1].type).toBe('REELS');expect(groups[1].views.knownSum).toBeNull();expect(groups[1].views.unavailablePosts).toBe(1);expect(groups.every((g:Json)=>g.sumOfPostReach.uniqueAudience===false&&g.smallSample)).toBe(true);
});
test('empty filtered pages keep navigation without inventing a winner or zero totals',async()=>{
 const b=varied(r=>{r.data.items=[];r.data.coverage.matched=0;r.data.coverage.outsideWindow=4;});
 const a=await rankInsights(b,options(),'views'),f=await compareFormats(b,options());expect(a.data.items).toEqual([]);expect(f.data.items).toEqual([]);expect(a.data.pagination.hasMore).toBe(true);expect(a.data.coverage.representsWholeWindow).toBe(false);
});
test('rejects malformed source, coverage, dates, duplicate IDs, counters and insight periods',async()=>{
 const changes=[(r:Json)=>r.provenance.account='other',(r:Json)=>r.data.coverage.scanned=1,(r:Json)=>r.data.items[0].publishedAt='2020-01-01T00:00:00Z',(r:Json)=>r.data.items[1].id=r.data.items[0].id,(r:Json)=>r.data.items[0].likes=-1,(r:Json)=>r.data.items[0].insights.metrics[0].period='day',(r:Json)=>r.data.pagination.nextCursor="bad'cursor",(r:Json)=>r.data.items[0].insights.metrics[1].name='views'];
 for(const change of changes) await expect(rankInsights(varied(change),options(),'reach')).rejects.toHaveProperty('code','PROVIDER_RESPONSE_INVALID');
});
test('ranking overflow and unavailable selected counter are explicit',async()=>{
 await expect(rankInsights(varied(r=>{r.data.items[0].likes=Number.MAX_VALUE;r.data.items[0].comments=Number.MAX_VALUE;}),options(),'likes_comments')).rejects.toHaveProperty('code','PROVIDER_RESPONSE_INVALID');
 const r=await rankInsights(base(),reportOptions(day(8),day(1)),'likes');expect(r.data.items[0].score).toBeNull();expect(r.data.partial).toBe(true);
});
test('overview issues only three independent bounded reads, preserves components and synthetic marker',async()=>{
 const b=base(),calls:string[]=[];let running=0,max=0;
 const wrapper:BrokerClient={health:()=>b.health(),execute:async input=>{calls.push(input.operation);max=Math.max(max,++running);try{await Bun.sleep(5);return await b.execute(input);}finally{running--;}}};
 const r=await consolidatedOverview(wrapper,options());expect(calls.sort()).toEqual(['account.insights','analytics.recent','audience.insights']);expect(max).toBe(3);expect(r.provenance.requests).toBe(18);expect(r.provenance.synthetic).toBe(true);expect(r.provenance.period).toBe('component_specific');expect(r.data.periodsCombined).toBe(false);expect(r.data.atomicSnapshot).toBe(false);expect(r.data.content.ranking.metric).toBe('total_interactions');expect(r.data.content.pagination.nextCommand).toContain('--timeframe this_month');expect(Object.keys(r.provenance.components)).toEqual(['account','audience','content']);
});
test('overview failure waits for all reads and never returns successful partial authentication',async()=>{
 const b=base();let completed=0;
 const denied:BrokerClient={health:()=>b.health(),execute:async i=>{try{if(i.operation==='audience.insights')throw new AppError('PERMISSION_DENIED','Denied',false,3);await Bun.sleep(5);return await b.execute(i);}finally{completed++;}}};
 await expect(consolidatedOverview(denied,options())).rejects.toHaveProperty('code','PERMISSION_DENIED');expect(completed).toBe(3);
});
test('overview demography mismatch fails while empty unavailable demography stays partial',async()=>{
 const b=base();for(const invalid of [true,false]){const wrapper:BrokerClient={health:()=>b.health(),execute:async i=>{const r=await b.execute(i);if(i.operation==='audience.insights'){if(invalid)r.data.timeframe='wrong';else{r.data.items=[];r.data.status='unavailable';r.data.partial=true;}}return r;}};
 if(invalid)await expect(consolidatedOverview(wrapper,options())).rejects.toHaveProperty('code','PROVIDER_RESPONSE_INVALID');else expect((await consolidatedOverview(wrapper,options())).data.partial).toBe(true);}
});
test('invalid windows, metrics, dimensions and limits fail before any broker calls',async()=>{
 let calls=0;const b:BrokerClient={health:async()=>({}),execute:async()=>{calls++;throw new Error('UNEXPECTED');}};
 await expect(rankInsights(b,{...options(),until:''},'views')).rejects.toHaveProperty('code','INVALID_ARGUMENT');await expect(rankInsights(b,options(),'bogus')).rejects.toHaveProperty('code','INVALID_ARGUMENT');await expect(compareFormats(b,{...options(),limit:5})).rejects.toHaveProperty('code','INVALID_ARGUMENT');await expect(consolidatedOverview(b,{...options(),timeframe:'last_90_days'})).rejects.toHaveProperty('code','INVALID_ARGUMENT');expect(calls).toBe(0);
});
test('CLI preserves old modes, implements new modes/help, and fails incomplete inputs as JSON',async()=>{
 const b=base(),range=['--since',day(8),'--until',day(1)];
 for(const command of [['analytics','top'],['analytics','formats'],['analytics','top',...range,'--metric','views'],['analytics','formats',...range],['analytics','overview',...range]]){const output:string[]=[];expect(await runCli([...command,'--json'],b,x=>output.push(x))).toBe(0);expect(JSON.parse(output[0]!).success).toBe(true);}
 for(const name of ['top','formats','overview']){const text:string[]=[];expect(await runCli(['analytics',name,'--help'],b,x=>text.push(x))).toBe(0);for(const part of ['USE','EXAMPLES','FONTES','--since','--until'])expect(text.join('')).toContain(part);}
 for(const args of [['analytics','top','--metric','reach'],['analytics','formats','--since',day(8)],['analytics','top',...range,'--limit','5'],['analytics','overview']]){const out:string[]=[];expect(await runCli([...args,'--json'],b,x=>out.push(x))).toBe(2);expect(JSON.parse(out[0]!).error.code).toBe('INVALID_ARGUMENT');}
});
test('new reads preserve permission denial before resolving credentials or HTTP',async()=>{
 let touched=0;const b=new FakeBroker({allowed:async()=>false,resolveSecret:async()=>{touched++;return '';},http:async()=>{touched++;throw new Error('NO_HTTP');}});
 for(const read of [()=>rankInsights(b,options(),'reach'),()=>compareFormats(b,options()),()=>consolidatedOverview(b,options())])await expect(read()).rejects.toHaveProperty('code','PERMISSION_DENIED');expect(touched).toBe(0);
});
