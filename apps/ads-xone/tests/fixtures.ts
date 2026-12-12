import { ACCOUNT_ID, NUMERIC_ACCOUNT_ID, type Json, type Invocation } from '../src/contract.ts';
import { executeAdsRead, type BrokerPorts } from '../src/broker-action.ts';
export const TOKEN='FIXTURE_ADS_ONLY_NOT_A_REAL_SECRET_20261201';
export const range=()=>({since:new Date(Date.now()-7*86400000).toISOString().slice(0,10),until:new Date(Date.now()-86400000).toISOString().slice(0,10)});
export const account={id:ACCOUNT_ID,account_id:NUMERIC_ACCOUNT_ID,name:'X-One fixture',account_status:1,currency:'BRL',timezone_name:'America/Sao_Paulo'};
export function fixtureHttp(url:URL):Response {
  const edge=url.pathname.split('/').at(-1);
  if(edge===ACCOUNT_ID)return Response.json(account,{headers:{'facebook-api-version':'v25.0'}});
  if(edge==='insights'){
    const r=JSON.parse(url.searchParams.get('time_range')!);
    return Response.json({data:[{account_id:NUMERIC_ACCOUNT_ID,account_name:'X-One fixture',campaign_id:'111',campaign_name:'Campanha',adset_id:'222',adset_name:'Conjunto',ad_id:'333',ad_name:'Anúncio',account_currency:'BRL',date_start:r.since,date_stop:r.until,spend:'1234.56',impressions:'9007199254740993',clicks:'12',actions:[{action_type:'purchase',value:'2'}]}]});
  }
  return Response.json({data:[{id:'111',account_id:NUMERIC_ACCOUNT_ID,campaign_id:'222',adset_id:'333',name:'Nome fixture',status:'ACTIVE',effective_status:'ACTIVE',objective:'OUTCOME_SALES',optimization_goal:'OFFSITE_CONVERSIONS',billing_event:'IMPRESSIONS'}]});
}
export function fixture(overrides:Partial<BrokerPorts>={}) {
  const calls={secret:0,http:0,audits:[] as Json[],urls:[] as string[]};
  const ports:BrokerPorts={identity:async()=>({contextId:'ctx_fixture',agentId:'fixture'}),allowed:async()=>true,connection:async()=>({provider:'meta-ads',connection:'xone',status:'active',scopes:['ads_read']}),resolveSecret:async()=>{calls.secret++;return TOKEN;},audit:async e=>{calls.audits.push(e);},http:async(url,options)=>{calls.http++;calls.urls.push(url.toString());if(options.method!=='GET'||options.redirect!=='error'||new Headers(options.headers).get('authorization')!==`Bearer ${TOKEN}`)throw new Error('BAD_FIXTURE_REQUEST');return fixtureHttp(url);},...overrides};
  const broker={health:async()=>{await executeAdsRead({operation:'health'},ports,true);return {configured:true,externalVerified:false};},execute:async(i:Invocation)=>{const out=await executeAdsRead(i,ports);out.result.provenance.synthetic=true;return out.result;}};
  return {calls,ports,broker};
}
