// QA-only entrypoint copied into an ephemeral app. Never included in deployment.
import { runCli } from '../src/cli.ts';
import { runRavi } from '../src/ravi-port.ts';
import { fixture, fixtureHttp } from './fixtures.ts';
import { AppError } from '../src/contract.ts';
import { writeFileSync } from 'node:fs';
async function command(args:string[]) {
  const r=await runRavi([...args,'--json']);
  if(r.exitCode)throw new AppError('PERMISSION_DENIED');
  return JSON.parse(r.stdout);
}
const identity=await command(['context','whoami']);
if(!identity.parentContextId||!String(identity.issuedFor).startsWith('app:'))throw new Error('CHILD_CONTEXT_REQUIRED');
const f=fixture({identity:async()=>({contextId:identity.contextId,agentId:identity.agentId}),allowed:async(p,t,i)=>(await command(['context','check',p,t,i])).allowed===true});
f.ports.http=async (url)=>{
  f.calls.http++;
  const res=fixtureHttp(url);
  if(url.pathname.endsWith('/campaigns')){
    const body=await res.json();
    if(url.searchParams.has('after'))body.data=[];
    else body.paging={next:'https://unused.example/ignored',cursors:{after:'QA_NEXT'}};
    return Response.json(body);
  }
  return res;
};
process.exitCode=await runCli(Bun.argv.slice(2),f.broker);
writeFileSync(new URL('../qa-result.json',import.meta.url),JSON.stringify({synthetic:true,childContextVerified:true,secretReads:f.calls.secret,httpCalls:f.calls.http}));
