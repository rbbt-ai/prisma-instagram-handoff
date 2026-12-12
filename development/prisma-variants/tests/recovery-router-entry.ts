// Synthetic only: copied to a temporary QA app, never packaged for production.
import { Database } from 'bun:sqlite';
import { writeFileSync } from 'node:fs';
import { runCli } from '../src/cli.ts';
import { runRavi } from '../src/ravi-port.ts';
import { FakeBroker } from './fixtures.ts';
import { CampaignApi, CampaignStore, publishCampaign, runCampaign, type CampaignInput } from '../src/campaign.ts';
import { recoverReply } from '../src/recovery.ts';
import { ACCOUNT_ID, USERNAME, AppError } from '../src/contract.ts';
async function command(args:string[]) { const r=await runRavi([...args,'--json']);if(r.exitCode)throw new Error('QA_CONTEXT_FAILED');return JSON.parse(r.stdout); }
const identity=await command(['context','whoami']);
if(!identity.parentContextId || !String(identity.issuedFor).startsWith('app:'))throw new Error('QA_CHILD_REQUIRED');
const evidence={fixture:true,childContextVerified:true,realMetaRequests:0,realCredentialReads:0,fixtureRequests:0};
const fake={call:async(input:CampaignInput,execute:boolean)=>{
  const access=await command(['context','check',input.action==='status'?'read':'mutate','instagram.prisma',`campaign.${input.action}`]);
  if(!access.allowed)throw new AppError('PERMISSION_DENIED','QA denied.');
  if(['run','publish','recover-reply'].includes(input.action) && !execute)return {status:'planned',account:USERNAME,result:{fixture:true}};
  const db=new Database(new URL('../qa-campaign.sqlite',import.meta.url).pathname);const store=new CampaignStore(db);
  if(input.action==='recover-reply' && !(db.query('SELECT id FROM campaign').get())) { db.run('INSERT INTO campaign(id,status,image_hash,media,enabled) VALUES (?,?,?,?,0)',['prisma-intro-20261210','published','fixture','180000000000001']);db.run('INSERT INTO comments(id,username,timestamp,state,error) VALUES (?,?,?,?,?)',[input.commentId!,'fixturevisitor',new Date().toISOString(),'uncertain','PROVIDER_UNCERTAIN']); }
  const api=new CampaignApi('FIXTURE_ONLY_TOKEN_123456',async(url,init)=>{
    evidence.fixtureRequests++;
    if(url.pathname.endsWith(ACCOUNT_ID))return Response.json({id:ACCOUNT_ID,username:USERNAME});
    if(url.pathname.endsWith('/media_publish'))return Response.json({id:'180000000000001'});
    if(url.pathname.endsWith('/media'))return Response.json({id:'180000000000002'});
    if(url.pathname.endsWith('180000000000002'))return Response.json({status_code:'FINISHED'});
    if(url.pathname.endsWith('180000000000001'))return Response.json({id:'180000000000001',owner:{id:ACCOUNT_ID},media_type:'IMAGE',media_product_type:'FEED'});
    if(url.pathname.endsWith('/comments'))return Response.json({data:[{id:'180000000000003',text:'PRISMA',username:'fixturevisitor',timestamp:new Date(Date.now()-60000).toISOString()}]});
    if(url.pathname.endsWith('/messages'))return Response.json({message_id:'mid.fixture',recipient_id:'123456789'});
    if(url.pathname.endsWith('/replies'))return init.method==='GET'?Response.json({data:[]}):Response.json({id:'123456789'});
    if(url.pathname.endsWith('180000000000003'))return Response.json({id:'180000000000003',media:{id:'180000000000001'}});
    throw new Error('QA_UNEXPECTED_REQUEST');
  });
  try {const result=input.action==='publish'?await publishCampaign(store,api,input.imageUrl!):input.action==='run'?await runCampaign(store,api):input.action==='recover-reply'?await recoverReply(store,api,input,identity.contextId):store.status();return {status:'executed',account:USERNAME,result};}finally{db.close();}
}};
const outputs:string[]=[];
process.exitCode=await runCli(Bun.argv.slice(2),new FakeBroker(),s=>{outputs.push(s);console.log(s);},fake);
writeFileSync(new URL('../qa-debug.json',import.meta.url),JSON.stringify({exitCode:process.exitCode,outputs}));
writeFileSync(new URL('../qa-result.json',import.meta.url),JSON.stringify(evidence));
