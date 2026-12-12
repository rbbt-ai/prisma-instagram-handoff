import { describe,it,expect } from 'bun:test';
import { readAds } from '../src/meta-read.ts';
import { executeAdsRead } from '../src/broker-action.ts';
import { validateInvocation, ACCOUNT_ID, NUMERIC_ACCOUNT_ID, encodeCursor, type Invocation } from '../src/contract.ts';
import { runCli } from '../src/cli.ts';
import { RaviBrokerClient } from '../src/ravi-port.ts';
import { fixture,fixtureHttp,account,TOKEN,range } from './fixtures.ts';

describe('X-One read contract',()=>{
  for (const operation of ['health','account','campaigns','adsets','ads','insights'] as const) it(`bounded ${operation}`,async()=>{
    const f=fixture();const i:Invocation={operation,...(operation==='insights'?range():{})};
    const out=await executeAdsRead(i,f.ports);
    expect(out.status).toBe('executed');expect(out.result.provenance.requests).toBe(['health','account'].includes(operation)?1:2);
    expect(out.result.data.account.id).toBe(ACCOUNT_ID);expect(f.calls.secret).toBe(1);
    expect(JSON.stringify(out)).not.toContain(TOKEN);expect(JSON.stringify(f.calls.audits)).not.toContain(TOKEN);
    expect(f.calls.urls.every(u=>!u.includes(TOKEN)&&!u.includes('access_token'))).toBe(true);
    if(operation==='insights'){
      expect(out.result.data.items[0].impressions).toBe('9007199254740993');expect(out.result.data.items[0].reach).toBeNull();expect(out.result.data.items[0].spend).toBe('1234.56');expect(out.result.data.items[0].action_values).toBeNull();expect(out.result.data.range.timezone).toBe('America/Sao_Paulo');
    }
  });
  for (const level of ['account','campaign','adset','ad'] as const) it(`insights level ${level}`,async()=>{
    const f=fixture();const out=await executeAdsRead({operation:'insights',...range(),level},f.ports);expect(out.result.data.level).toBe(level);expect(out.result.data.items[0][`${level}_id`]).toBeDefined();
  });
  for (const i of [{operation:'delete'}, {operation:'account',accountId:'act_2'}, {operation:'campaigns',limit:0},{operation:'ads',limit:51},{operation:'account',after:'bad'},{operation:'insights',since:'2026-02-30',until:'2026-03-01'},{operation:'insights',...range(),level:'pixel'},{operation:'insights',since:'2020-01-01',until:'2020-01-31'}]) it(`reject invalid ${JSON.stringify(i)}`,()=>expect(()=>validateInvocation(i)).toThrow());
  it('dry-run authorizes without secret or network',async()=>{const f=fixture();const out=await executeAdsRead({operation:'account'},f.ports,true);expect(out.secretResolved).toBe(false);expect(f.calls.secret+f.calls.http).toBe(0);});
  for(const which of ['permission','missing','disabled','wrong','scope','context'])it(`deny ${which} before provider`,async()=>{
    const f=fixture();if(which==='permission')f.ports.allowed=async()=>false;
    if(which==='context')f.ports.identity=async()=>({contextId:'',agentId:''});
    if(which!=='permission'&&which!=='context')f.ports.connection=async()=>which==='missing'?null:{provider:which==='wrong'?'other':'meta-ads',connection:'xone',status:which==='disabled'?'disabled':'active',scopes:which==='scope'?[]:['ads_read']};
    await expect(executeAdsRead({operation:'account'},f.ports)).rejects.toThrow();expect(f.calls.secret+f.calls.http).toBe(0);
  });
  it('empty page with continuation; query-bound cursor; no next URL followed',async()=>{
    const i:Invocation={operation:'campaigns',limit:3};let calls=0;
    const first=await readAds(i,TOKEN,async(url)=>{calls++;if(url.pathname.endsWith(ACCOUNT_ID))return Response.json(account);return Response.json({data:[],paging:{next:'https://evil.invalid?token='+TOKEN,cursors:{after:'PAGE_2'}}});});
    expect(calls).toBe(2);expect(first.data.pagination.hasMore).toBe(true);expect(JSON.stringify(first)).not.toContain('evil');
    const cursor=first.data.pagination.nextCursor;
    expect(()=>validateInvocation({...i,after:cursor})).not.toThrow();expect(()=>validateInvocation({...i,limit:2,after:cursor})).toThrow();expect(()=>validateInvocation({operation:'ads',limit:3,after:cursor})).toThrow();
    const second=await readAds({...i,after:cursor},TOKEN,async url=>{if(url.pathname.endsWith(ACCOUNT_ID))return Response.json(account);expect(url.hostname).toBe('graph.facebook.com');expect(url.searchParams.get('after')).toBe('PAGE_2');return Response.json({data:[]});});
    expect(second.data.pagination.hasMore).toBe(false);expect(second.data.pagination.nextCommand).toBeNull();
  });
  for(const paging of [{next:'next',cursors:{after:'https://evil'}},{next:'next'},{next:'next',cursors:{after:'AGAIN'}}])it('reject unsafe/missing/repeated cursor',async()=>{
    const i:Invocation={operation:'ads',after:encodeCursor('AGAIN',{operation:'ads'})};await expect(readAds(i,TOKEN,async u=>u.pathname.endsWith(ACCOUNT_ID)?Response.json(account):Response.json({data:[],paging}))).rejects.toMatchObject({code:'PROVIDER_CURSOR_INVALID'});
  });
  it('rejects oversized page without silently dropping rows',async()=>{await expect(readAds({operation:'ads',limit:1},TOKEN,async u=>u.pathname.endsWith(ACCOUNT_ID)?Response.json(account):Response.json({data:[{id:'1'},{id:'2'}]}))).rejects.toMatchObject({code:'PROVIDER_RESPONSE_INVALID'});});
  it('account mismatch prevents edge access',async()=>{let calls=0;await expect(readAds({operation:'ads'},TOKEN,async()=>{calls++;return Response.json({...account,account_id:'2'});})).rejects.toMatchObject({code:'ACCOUNT_MISMATCH'});expect(calls).toBe(1);});
  it('foreign row fails',async()=>{await expect(readAds({operation:'ads'},TOKEN,async u=>u.pathname.endsWith(ACCOUNT_ID)?Response.json(account):Response.json({data:[{id:'1',account_id:'2'}]}))).rejects.toMatchObject({code:'ACCOUNT_MISMATCH'});});
  it('secret echoed by provider is never output',async()=>{await expect(readAds({operation:'account'},TOKEN,async()=>Response.json({...account,name:TOKEN}))).rejects.toMatchObject({code:'PROVIDER_RESPONSE_INVALID'});});
  for(const [code,status,expected] of [[190,400,'AUTH_EXPIRED'],[200,400,'PROVIDER_PERMISSION_DENIED'],[4,400,'RATE_OR_SERVICE_LIMIT'],[1,503,'RATE_OR_SERVICE_LIMIT'],[100,400,'PROVIDER_REQUEST_FAILED']] as const)it(`redacts provider error ${code}`,async()=>{
    let calls=0;try {await readAds({operation:'account'},TOKEN,async()=>{calls++;return Response.json({error:{code,message:TOKEN}},{status});});throw new Error('unexpected success');}catch(e){expect(e).toMatchObject({code:expected});expect(String(e)).not.toContain(TOKEN);}expect(calls).toBe(1);
  });
  it('stream cap, malformed JSON and network errors are sanitized',async()=>{
    for(const response of [new Response('x'.repeat(2000001)),new Response('<html>'+TOKEN)])await expect(readAds({operation:'account'},TOKEN,async()=>response)).rejects.toMatchObject({code:'PROVIDER_RESPONSE_INVALID'});
    await expect(readAds({operation:'account'},TOKEN,async()=>{throw new Error(TOKEN);})).rejects.toMatchObject({code:'NETWORK_ERROR'});
  });
  it('no non-GET endpoint from unknown input',async()=>{let calls=0;await expect(readAds({operation:'https://evil'} as any,TOKEN,async()=>{calls++;return Response.json({});})).rejects.toThrow();expect(calls).toBe(0);});
  it('invalid secret fails without fetch',async()=>{let calls=0;await expect(readAds({operation:'account'},'not token',async()=>{calls++;return Response.json({});})).rejects.toMatchObject({code:'AUTH_INVALID'});expect(calls).toBe(0);});
  it('insights rejects currency drift and dates outside requested range',async()=>{
    for(const extra of [{account_currency:'USD'},{date_start:'2020-01-01'},{spend:'NaN'}])await expect(readAds({operation:'insights',...range()},TOKEN,async u=>{
      if(u.pathname.endsWith(ACCOUNT_ID))return Response.json(account);const r=await fixtureHttp(u).json();Object.assign(r.data[0],extra);return Response.json(r);
    })).rejects.toMatchObject({code:'PROVIDER_RESPONSE_INVALID'});
  });
});
describe('real CLI and broker client',()=>{
  for(const argv of [['health','--local'],['account'],['campaigns','--limit','3'],['adsets'],['ads'],['insights','--since',range().since,'--until',range().until]])it(`CLI ${argv[0]}`,async()=>{
    const f=fixture();const lines:string[]=[];expect(await runCli([...argv,'--json'],f.broker,s=>lines.push(s))).toBe(0);const out=JSON.parse(lines[0]!);expect(out.success).toBe(true);expect(lines.length).toBe(1);
  });
  for(const argv of [['account','--remote'],['ads','--limit','1e1'],['health','--local','--remote'],['insights'],['ads','--since',range().since],['ads','--limit','1','--limit','2']])it(`CLI invalid ${argv.join(' ')}`,async()=>{
    const f=fixture();const lines:string[]=[];expect(await runCli(argv,f.broker,s=>lines.push(s))).toBe(2);expect(JSON.parse(lines[0]!).success).toBe(false);expect(f.calls.secret+f.calls.http).toBe(0);
  });
  it('client missing connection fails before secret invocation',async()=>{
    const args:string[][]=[];const b=new RaviBrokerClient(async a=>{args.push(a);return {exitCode:0,stdout:JSON.stringify(a[1]==='whoami'?{status:'active',contextId:'ctx_f',agentId:'fixture'}:a[1]==='check'?{allowed:true}:{success:false,error:{code:'CREDENTIAL_CONNECTION_NOT_FOUND',message:TOKEN}})};});await expect(b.execute({operation:'account'})).rejects.toMatchObject({code:'AUTH_MISSING'});expect(args.some(a=>a.includes('--params-json'))).toBe(false);
  });
  it('client refuses fabricated provenance',async()=>{
    const f=fixture();const valid=await executeAdsRead({operation:'account'},f.ports);valid.result.provenance.accountId='act_2';
    const b=new RaviBrokerClient(async a=>({exitCode:0,stdout:a.includes('--help')?'--params-json insights':JSON.stringify(a[1]==='whoami'?{status:'active',contextId:'ctx_f',agentId:'fixture'}:a[1]==='check'?{allowed:true}:a[1]==='connections'?{connection:{provider:'meta-ads',connection:'xone',status:'active',scopes:['ads_read']}}:valid)}));await expect(b.execute({operation:'account'})).rejects.toMatchObject({code:'BROKER_RESPONSE_INVALID'});
  });
});
