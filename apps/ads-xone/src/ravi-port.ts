import { ACCOUNT_ID, API_VERSION, AppError, MESSAGES, object, validateInvocation, type Invocation, type Json } from './contract.ts';
export interface BrokerClient { health(): Promise<Json>; execute(input:Invocation): Promise<Json> }
export type Runner = (args:string[])=>Promise<{exitCode:number;stdout:string}>;
export const runRavi: Runner = async args => {
  const child=Bun.spawn(['ravi',...args],{stdin:'ignore',stdout:'pipe',stderr:'pipe',env:process.env});
  let timedOut=false;
  const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},65000);
  try {
    const [stdout,,exitCode]=await Promise.all([new Response(child.stdout).text(),new Response(child.stderr).text(),child.exited]);
    if (timedOut) throw new AppError('TIMEOUT');
    if (stdout.length>2000000) throw new AppError('BROKER_RESPONSE_INVALID');
    return {exitCode,stdout};
  } finally { clearTimeout(timer); }
};
export class RaviBrokerClient implements BrokerClient {
  constructor(private run:Runner=runRavi) {}
  async json(args:string[]):Promise<Json> {
    const result=await this.run([...args,'--json']);let out:Json;
    try { out=JSON.parse(result.stdout); } catch { throw new AppError('BROKER_RESPONSE_INVALID'); }
    if (!object(out)) throw new AppError('BROKER_RESPONSE_INVALID');
    if (result.exitCode || out.success===false) {
      const code=out.error?.code;
      if (code==='CREDENTIAL_CONNECTION_NOT_FOUND') throw new AppError('AUTH_MISSING');
      throw new AppError(typeof code==='string'&&Object.hasOwn(MESSAGES,code)?code:'RAVI_ACTION_DENIED');
    }
    return out;
  }
  async authorized():Promise<void> {
    const i=await this.json(['context','whoami']);
    if (i.status!=='active'||!i.contextId||!i.agentId) throw new AppError('CONTEXT_REQUIRED');
    for (const args of [['use','credential','meta-ads:xone'],['execute','meta-ads','read'],['read','meta.ads-xone','read']]) {
      if ((await this.json(['context','check',...args])).allowed!==true) throw new AppError('PERMISSION_DENIED');
    }
    const response=await this.json(['credentials','connections','show','--provider','meta-ads','--connection','xone']);
    const c=response.connection;
    if (!object(c)||c.provider!=='meta-ads'||c.connection!=='xone') throw new AppError('ACCOUNT_MISMATCH');
    if (c.status!=='active') throw new AppError('AUTH_DISABLED');
    if (!Array.isArray(c.scopes)||!c.scopes.includes('ads_read')) throw new AppError('PERMISSION_DENIED');
    const help=await this.run(['credentials','meta-ads-xone','read','--help']);
    if (help.exitCode || !help.stdout.includes('--params-json') || !help.stdout.includes('insights')) throw new AppError('BROKER_ADAPTER_UNAVAILABLE');
  }
  async health():Promise<Json> {
    await this.authorized();
    return {configured:true,externalVerified:false,accountId:ACCOUNT_ID,readOnly:true,nextStep:'ravi ads-xone health --remote --json'};
  }
  async execute(input:Invocation):Promise<Json> {
    validateInvocation(input);await this.authorized();
    const out=await this.json(['credentials','meta-ads-xone','read','--params-json',JSON.stringify(input)]);
    const r=out.result,p=r?.provenance;
    if (out.status!=='executed'||out.secretResolved!==true||!object(r)||!object(r.data)||!object(p)||p.provider!=='meta'||p.apiVersion!==API_VERSION||p.accountId!==ACCOUNT_ID||p.synthetic===true||!Number.isInteger(p.requests)||p.requests<1||p.requests>2||r.data.account?.id!==ACCOUNT_ID||!Number.isFinite(Date.parse(p.collectionStartedAt))||!Number.isFinite(Date.parse(p.collectedAt))||Date.parse(p.collectedAt)<Date.parse(p.collectionStartedAt)||p.period!==(input.operation==='insights'?'requested_range':'current_at_collection')) throw new AppError('BROKER_RESPONSE_INVALID');
    if (input.operation==='insights'&&(r.data.range?.since!==input.since||r.data.range?.until!==input.until||r.data.level!==(input.level??'account'))) throw new AppError('BROKER_RESPONSE_INVALID');
    return r;
  }
}
