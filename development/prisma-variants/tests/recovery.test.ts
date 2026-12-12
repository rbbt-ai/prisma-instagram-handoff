import { test, expect } from 'bun:test';
import { Database } from 'bun:sqlite';
import { CampaignApi, CampaignStore, CAMPAIGN, REPLY } from '../src/campaign.ts';
import { recoverReply } from '../src/recovery.ts';
import { ACCOUNT_ID, USERNAME } from '../src/contract.ts';
const id='18084367085402966',media='18110491907253839';
const input={action:'recover-reply' as const,commentId:id,receiptSha256:'a'.repeat(64),dmDelivered:true};
function fixture(){
 const db=new Database(':memory:');const store=new CampaignStore(db);
 db.run('INSERT INTO campaign(id,status,image_hash,media,enabled) VALUES (?,?,?,?,0)',[CAMPAIGN,'published','fixture',media]);
 db.run('INSERT INTO comments(id,username,timestamp,state,error) VALUES (?,?,?,?,?)',[id,'visitor',new Date().toISOString(),'uncertain','PROVIDER_UNCERTAIN']);
 const calls:any[]=[];const state={failure:false,wrong:false,existing:false,pages:false,foreign:false};
 const api=()=>new CampaignApi('FIXTURE_ONLY_TOKEN_12345',async(url,init)=>{
  const path=url.pathname.split('/').slice(2).join('/');calls.push({path,method:init.method,body:init.body});
  if(path===ACCOUNT_ID)return Response.json({id:ACCOUNT_ID,username:USERNAME});
  if(path===media)return Response.json({id:media,owner:{id:ACCOUNT_ID},media_type:'IMAGE',media_product_type:'FEED'});
  if(path===id)return Response.json({id,media:{id:state.wrong?'999999':media}});
  if(path===`${id}/replies`&&init.method==='GET')return Response.json({data:state.existing?[{id:'123456789',text:REPLY,from:{id:state.foreign?'888888':ACCOUNT_ID,username:state.foreign?'someone':USERNAME}}]:[],...(state.pages?{paging:{next:'ignored',cursors:{after:'NEXT'}}}:{})});
  if(path===`${id}/replies`&&init.method==='POST'){if(state.failure)throw new Error('SECRET_DO_NOT_LOG');return Response.json({id:'123456789'});}
  throw new Error('unexpected request');
 });return {db,store,calls,state,api};
}
test('operator delivery receipt sends only one reply; repeat is local and no fabricated DM ID',async()=>{
 const f=fixture();const a=await recoverReply(f.store,f.api(),input,'actor');expect(a.sentDM).toBe(false);
 expect(f.calls.filter(c=>c.method==='POST').map(c=>c.path)).toEqual([`${id}/replies`]);
 const n=f.calls.length;await recoverReply(f.store,f.api(),input,'actor');expect(f.calls.length).toBe(n);
 const row=f.db.query('SELECT * FROM comments').get() as any;expect(row.state).toBe('done');expect(row.message_id).toBeNull();expect(f.store.row()?.enabled).toBe(0);
 const r=f.db.query('SELECT * FROM reply_recovery').get() as any;expect(r.actor_context_id).toBe('actor');expect(r.original_error).toBe('PROVIDER_UNCERTAIN');
});
test('uncertain reply cannot retry; later confirmed reply reconciles without POST',async()=>{
 const f=fixture();f.state.failure=true;await expect(recoverReply(f.store,f.api(),input,'actor')).rejects.toThrow('Resultado');
 f.state.failure=false;await expect(recoverReply(f.store,f.api(),input,'actor')).rejects.toThrow('não repetir');
 expect(f.calls.filter(c=>c.method==='POST').length).toBe(1);
 f.state.existing=true;await recoverReply(f.store,f.api(),input,'actor');expect(f.calls.filter(c=>c.method==='POST').length).toBe(1);
});
test('preexisting owned reply reconciles without writing to Meta',async()=>{
 const f=fixture();f.state.existing=true;await recoverReply(f.store,f.api(),input,'actor');expect(f.calls.some(c=>c.method==='POST')).toBe(false);
});
test('other commenters cannot spoof an owned reply',async()=>{
 const f=fixture();f.state.existing=true;f.state.foreign=true;await recoverReply(f.store,f.api(),input,'actor');expect(f.calls.filter(c=>c.method==='POST').length).toBe(1);
});
test('wrong media and incomplete pagination stop before POST',async()=>{
 for(const key of ['wrong','pages'] as const){const f=fixture();f.state[key]=true;await expect(recoverReply(f.store,f.api(),input,'actor')).rejects.toThrow();expect(f.calls.some(c=>c.method==='POST')).toBe(false);}
});
test('missing attestation, wrong hash, foreign state and running campaign fail closed',async()=>{
 for(const change of [(f:any)=>{},(f:any)=>f.db.run("UPDATE comments SET state='pending'"),(f:any)=>f.db.run('UPDATE campaign SET enabled=1')]){
  const f=fixture();change(f);await expect(recoverReply(f.store,f.api(),{...input,dmDelivered:false},'actor')).rejects.toThrow();expect(f.calls.length).toBe(0);
 }
 for(const sql of ["UPDATE comments SET state='pending'","UPDATE campaign SET enabled=1","UPDATE comments SET message_id='real-id'"]){const f=fixture();f.db.run(sql);await expect(recoverReply(f.store,f.api(),input,'actor')).rejects.toThrow();expect(f.calls.length).toBe(0);}
 const f=fixture();await recoverReply(f.store,f.api(),input,'actor');await expect(recoverReply(f.store,f.api(),{...input,receiptSha256:'b'.repeat(64)},'actor')).rejects.toThrow('Recibo diferente');
});
test('crashed reply phase never posts again even with no visible reply',async()=>{
 const f=fixture();f.state.wrong=true;await expect(recoverReply(f.store,f.api(),input,'actor')).rejects.toThrow();f.state.wrong=false;
 f.db.run("UPDATE reply_recovery SET phase='reply_inflight'");f.db.run("UPDATE comments SET state='reply_inflight'");
 await expect(recoverReply(f.store,f.api(),input,'actor')).rejects.toThrow('não repetir');expect(f.calls.some(c=>c.method==='POST')).toBe(false);
});
test('concurrent recoveries are excluded',async()=>{
 const f=fixture();const first=recoverReply(f.store,f.api(),input,'actor');await expect(recoverReply(f.store,f.api(),input,'actor')).rejects.toThrow();await first;expect(f.calls.filter(c=>c.method==='POST').length).toBe(1);
});
import { runCli } from '../src/cli.ts';
import { FakeBroker } from './fixtures.ts';
import { RaviCampaignClient } from '../src/campaign-port.ts';
test('CLI requires attestation and transports literal recovery arguments',async()=>{
 const seen:any[]=[];const fake={call:async(i:any,e:boolean)=>{seen.push({i,e});return {status:e?'executed':'planned',account:USERNAME,result:{}};}};
 const args=['campaign','recover-reply','--comment-id',id,'--receipt-sha256',input.receiptSha256,'--dm-delivered','--json'];
 expect(await runCli(args,new FakeBroker(),()=>{},fake)).toBe(3);
 expect(await runCli([...args,'--execute'],new FakeBroker(),()=>{},fake)).toBe(0);
 expect(seen.map(x=>x.e)).toEqual([false,true]);expect(seen[0].i).toEqual(input);
 expect(await runCli(args.filter(a=>a!=='--dm-delivered'),new FakeBroker(),()=>{},fake)).toBe(2);
 const client=new RaviCampaignClient(async argv=>{expect(argv).toEqual(['credentials','instagram-prisma-campaign','recover-reply','--comment-id',id,'--receipt-hash',input.receiptSha256,'--dm-delivered','--execute','--json']);return {exitCode:0,stdout:JSON.stringify({status:'executed',account:USERNAME,result:{}})};});
 await client.call(input,true);
});
test('resume CLI validates media ID and forwards execute without sends',async()=>{
 const client=new RaviCampaignClient(async argv=>{expect(argv).toEqual(['credentials','instagram-prisma-campaign','resume','--media-id',media,'--execute','--json']);return {exitCode:0,stdout:JSON.stringify({status:'executed',account:USERNAME,result:{enabled:true,requests:0}})};});
 expect(await runCli(['campaign','resume','--media-id',media,'--execute','--json'],new FakeBroker(),()=>{},client)).toBe(0);
 expect(await runCli(['campaign','resume','--execute','--json'],new FakeBroker(),()=>{},client)).toBe(2);
 await expect(client.call({action:'resume',mediaId:'invalid'},true)).rejects.toThrow();
});
