import { describe, test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { CampaignApi, CampaignStore, publishCampaign, runCampaign, eligible, validateCampaign, DM, REPLY, CAMPAIGN, DM_VARIANTS, REPLY_VARIANTS, commenterLabel } from '../src/campaign.ts';
import { ACCOUNT_ID, USERNAME } from '../src/contract.ts';
import { runCli } from '../src/cli.ts';
import { FakeBroker } from './fixtures.ts';
import { RaviCampaignClient } from '../src/campaign-port.ts';
const media = '180000000000001', container = '180000000000002', commentId = '180000000000003';
const now = Date.now();
const comment = { id:commentId, text:'Quero PRISMA!', username:'visitor', timestamp:new Date(now-60000).toISOString() };
const imageUrl = 'https://cdn.example.org/prisma.jpg';
function fixture() {
  const db = new Database(':memory:'); const store = new CampaignStore(db);
  const calls: {path:string;method:string;body:any}[] = [];
  const state = { comments:[comment], next:null as string|null, failure:'', wrong:false, containerState:'FINISHED' };
  const api = () => new CampaignApi('FIXTURE_ONLY_TOKEN_12345', async (url, init) => {
    expect(url.hostname).toBe('graph.facebook.com'); expect(url.href).not.toContain('TOKEN'); expect(init.redirect).toBe('error');
    const path = url.pathname.split('/').slice(2).join('/');
    calls.push({path,method:init.method!,body:init.body ? JSON.parse(init.body as string) : null});
    if (state.failure === path) throw new Error('FAKE_SECRET_DO_NOT_LEAK');
    if (path === ACCOUNT_ID) return Response.json({id:ACCOUNT_ID,username:state.wrong?'other':USERNAME});
    if (path.endsWith('/media_publish')) return Response.json({id:media});
    if (path.endsWith('/media')) return Response.json({id:container});
    if (path === container) return Response.json({status_code:state.containerState});
    if (path === media) return Response.json({id:media,owner:{id:ACCOUNT_ID},media_type:'IMAGE',media_product_type:'FEED'});
    if (path.endsWith('/comments')) return Response.json({data:state.comments,...(state.next ? {paging:{next:'https://graph.facebook.com/?access_token=SECRET',cursors:{after:state.next}}} : {})});
    if (path.endsWith('/messages')) return Response.json({message_id:'mid.fixture',recipient_id:'123456789'});
    if (path.endsWith('/replies')) return Response.json({id:'123456789'});
    throw new Error('unexpected path');
  });
  return {db,store,state,calls,api};
}
describe('Prisma fixed campaign', () => {
  test('publishes once; bound image cannot change',async()=>{
    const f=fixture(); await publishCampaign(f.store,f.api(),imageUrl); await publishCampaign(f.store,f.api(),imageUrl);
    expect(f.calls.filter(c=>c.method==='POST').length).toBe(2);
    expect(f.store.row()?.media).toBe(media);
    await expect(publishCampaign(f.store,f.api(),'https://cdn.example.org/other.jpg')).rejects.toThrow('outra arte');
  });
  test('container waiting resumes without recreating',async()=>{
    const f=fixture(); f.state.containerState='IN_PROGRESS'; await publishCampaign(f.store,f.api(),imageUrl);
    f.state.containerState='FINISHED'; await publishCampaign(f.store,f.api(),imageUrl);
    expect(f.calls.filter(c=>c.path.endsWith('/media')).length).toBe(1);
  });
  test('uncertain publication never retried',async()=>{
    const f=fixture(); f.state.failure=`${ACCOUNT_ID}/media_publish`;
    await expect(publishCampaign(f.store,f.api(),imageUrl)).rejects.toThrow('Resultado não confirmado');
    f.state.failure=''; const count=f.calls.length;
    await expect(publishCampaign(f.store,f.api(),imageUrl)).rejects.toThrow('não confirmada');
    expect(f.calls.length).toBe(count); expect(f.store.row()?.status).toBe('publish_uncertain');
  });
  test('wrong identity stops before POST',async()=>{
    const f=fixture(); f.state.wrong=true;
    await expect(publishCampaign(f.store,f.api(),imageUrl)).rejects.toThrow('Conta diferente');
    expect(f.calls.length).toBe(1);
  });
  test('DM before public reply; duplicate polls produce no duplicate sends',async()=>{
    const f=fixture(); await publishCampaign(f.store,f.api(),imageUrl);
    await runCampaign(f.store,f.api(),now); await runCampaign(f.store,f.api(),now);
    const sends=f.calls.filter(c=>c.path.endsWith('/messages')||c.path.endsWith('/replies'));
    expect(sends.map(c=>c.body)).toEqual([{recipient:{comment_id:commentId},message:{text:DM_VARIANTS[0]!.replace("{nome}","@visitor")}},{message:REPLY_VARIANTS[0]!.replace("{nome}","@visitor")}]);
    expect((f.store.status().comments[0] as any).state).toBe('done');
  });
  test('uncertain DM stops public reply and pauses campaign',async()=>{
    const f=fixture(); await publishCampaign(f.store,f.api(),imageUrl); f.state.failure=`${ACCOUNT_ID}/messages`;
    await expect(runCampaign(f.store,f.api(),now)).rejects.toThrow('Resultado não confirmado');
    expect(f.calls.some(c=>c.path.endsWith('/replies'))).toBe(false); expect(f.store.row()?.enabled).toBe(0);
    expect(JSON.stringify(f.store.status())).not.toContain('FAKE_SECRET');
  });
  test('pending page overflow is retained and cursor never fetched as URL',async()=>{
    const f=fixture(); await publishCampaign(f.store,f.api(),imageUrl);
    f.state.comments=Array.from({length:8},(_,i)=>({...comment,id:String(180000000000010+i)})); f.state.next='NEXT_1';
    await runCampaign(f.store,f.api(),now);
    expect((f.db.query("SELECT count(*) AS n FROM comments WHERE state='pending'").get() as any).n).toBe(3);
    f.state.comments=[];f.state.next=null; await runCampaign(f.store,f.api(),now);
    expect((f.db.query("SELECT count(*) AS n FROM comments WHERE state='done'").get() as any).n).toBe(8);
  });
  test('crash marker and lock fail closed',async()=>{
    const f=fixture(); await publishCampaign(f.store,f.api(),imageUrl);
    f.db.run('INSERT INTO campaign_lock(id) VALUES (1)');
    await expect(runCampaign(f.store,f.api(),now)).rejects.toThrow('Concilie');
    f.db.run('DELETE FROM campaign_lock');
    f.db.run('INSERT INTO comments(id,username,timestamp,state) VALUES (?,?,?,?)',[commentId,'visitor',comment.timestamp,'dm_inflight']);
    await expect(runCampaign(f.store,f.api(),now)).rejects.toThrow('conciliação');
  });
  test('only whole keyword, others, within seven days',()=>{
    expect(eligible(comment,now)).toBe(true);
    for(const c of [{...comment,text:'prismatico'},{...comment,username:USERNAME},{...comment,timestamp:new Date(now-7*86400000).toISOString()},{...comment,timestamp:'garbage'},{...comment,timestamp:new Date(now+1000).toISOString()}]) expect(eligible(c,now)).toBe(false);
  });
  test('URL validation and fields reject unsupported input',()=>{
    for(const imageUrl of ['file:///a.jpg','http://example.org/a.jpg','https://127.0.0.1/a.jpg','https://x.local/a.jpg','https://example.org/a.jpg?token=a','https://example.org/a.png']) expect(()=>validateCampaign({action:'publish',imageUrl})).toThrow();
    expect(()=>validateCampaign({action:'run',imageUrl})).toThrow();
  });
  test('CLI dry-run returns 3 and preserves explicit execution',async()=>{
    const calls:any[]=[]; const output:string[]=[];
    const fake={call:async(input:any,execute:boolean)=>{calls.push({input,execute});return {status:execute?'executed':'planned',account:USERNAME,result:{}};}};
    expect(await runCli(['campaign','run','--json'],new FakeBroker(),s=>output.push(s),fake)).toBe(3);
    expect(await runCli(['campaign','run','--execute','--json'],new FakeBroker(),s=>output.push(s),fake)).toBe(0);
    expect(calls.map(c=>c.execute)).toEqual([false,true]);
  });
  test('client uses native broker and sanitizes unknown output',async()=>{
    const client=new RaviCampaignClient(async args=>{expect(args.slice(0,3)).toEqual(['credentials','instagram-prisma-campaign','status']);return {exitCode:0,stdout:JSON.stringify({status:'executed',account:USERNAME,result:{status:'unpublished'}})}});
    expect((await client.call({action:'status'},false)).status).toBe('executed');
  });
});
test('parallel publishers share durable exclusion',async()=>{
  const f=fixture();const first=publishCampaign(f.store,f.api(),imageUrl);
  await expect(publishCampaign(f.store,f.api(),imageUrl)).rejects.toThrow('Concilie');await first;
  expect(f.calls.filter(c=>c.path.endsWith('/media_publish')).length).toBe(1);
});
test('response cap rejects without echoing provider content',async()=>{
  const api=new CampaignApi('FIXTURE_TOKEN',async()=>new Response('x'.repeat(256001)));
  await expect(api.identity()).rejects.toThrow('acima do limite');
});
test('native dry-run plan is passed through the app client',async()=>{
  const client=new RaviCampaignClient(async()=>({exitCode:3,stdout:JSON.stringify({success:false,error:{code:'WRITE_REQUIRES_EXECUTE',plan:{status:'planned',account:USERNAME,result:{requests:0}}}})}));
  expect((await client.call({action:'run'},false)).status).toBe('planned');
});
test('persisted successful DM resumes only the public reply',async()=>{
  const f=fixture();await publishCampaign(f.store,f.api(),imageUrl);
  f.db.run('INSERT INTO comments(id,username,timestamp,state,message_id) VALUES (?,?,?,?,?)',[commentId,'visitor',comment.timestamp,'dm_sent','mid.persisted']);
  await runCampaign(f.store,f.api(),now);
  expect(f.calls.filter(c=>c.path.endsWith('/messages')).length).toBe(0);
  expect(f.calls.filter(c=>c.path.endsWith('/replies')).length).toBe(1);
});

describe('approved personalized variations', () => {
  test('name or @ only; no presentation promise', () => {
    expect(commenterLabel({name:'Ana Maria',username:'ana'})).toBe('Ana Maria');
    expect(commenterLabel({username:'ana.silva'})).toBe('@ana.silva');
    expect(commenterLabel({name:'bad\u202Ename',username:'ana'})).toBe('@ana');
    expect(()=>commenterLabel({username:''})).toThrow();
    for (const text of [...DM_VARIANTS,...REPLY_VARIANTS]) {
      expect(text).toContain('{nome}'); expect(text).not.toContain('apresentação');
    }
  });
  test('persistent sequence cycles without adjacent repetition and preserves assignment', () => {
    const f=fixture(); let previous:any;
    for(let i=0;i<12;i++) {
      const c={id:String(180000000001000+i),username:'visitor'};
      const messages=f.store.messages(c);
      if(previous) {expect(messages.dm).not.toBe(previous.dm);expect(messages.reply).not.toBe(previous.reply);}
      expect(new CampaignStore(f.db).messages(c)).toEqual(messages);
      expect(messages.dm).toContain('@visitor');expect(messages.reply).toContain('@visitor');previous=messages;
    }
    expect((f.db.query('SELECT count(*) AS n FROM comment_variants').get() as any).n).toBe(12);
  });
  test('saved comment name survives processing and prior completed comments remain deduplicated',async()=>{
    const f=fixture(); f.state.comments=[{...comment,name:'Ana'} as any];
    await publishCampaign(f.store,f.api(),imageUrl);
    await runCampaign(f.store,f.api(),now);
    const count=f.calls.filter(c=>c.method==='POST').length;
    await runCampaign(new CampaignStore(f.db),f.api(),now);
    expect(f.calls.filter(c=>c.method==='POST').length).toBe(count);
    expect(f.calls.find(c=>c.path.endsWith('/messages'))?.body.message.text).toStartWith('Oi, Ana!');
  });
});
