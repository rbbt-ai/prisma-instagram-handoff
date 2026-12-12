import { expect,test } from 'bun:test';
import { validateCarousel } from './live-carousel.ts';
import { runCli } from '../src/cli.ts';
import { FakeBroker, fixture, json, POST_ID, FAKE_TOKEN } from './fixtures.ts';
import type { CommandRunner } from '../src/ravi-port.ts';

function runner(change:(value:any,args:string[])=>void=()=>{}) {
  const calls:string[][]=[];
  const broker=new FakeBroker({http:async u=>u.pathname.endsWith('/children') ? json({data:[11,12,13,14].map(n=>({id:`180000000000000${n}`,media_type:'IMAGE'}))}) : fixture(u)});
  const run:CommandRunner=async args=>{
    calls.push(args);const output:string[]=[];const exitCode=await runCli(args.slice(1),broker,s=>output.push(s));
    const e=JSON.parse(output[0]!);if(e.provenance){e.provenance.provider='meta';e.provenance.synthetic=false;}
    const outer={ok:exitCode===0,callerContextId:'PRIVATE_PARENT',childContextId:'PRIVATE_CHILD',result:e};change(outer,args);
    return {exitCode,stdout:JSON.stringify(outer)};
  };
  return {calls,run};
}
test('acceptance checks two alias pages and keeps only counts',async()=>{
  const f=runner(),report=await validateCarousel(POST_ID,f.run);
  expect(report.passed).toBe(true);expect(report.requests).toBe(6);expect(f.calls).toHaveLength(2);
  for(const value of [POST_ID,FAKE_TOKEN,'RSC1_','PRIVATE_CHILD','PRIVATE_PARENT','18000000000000011'])expect(JSON.stringify(report)).not.toContain(value);
});
test('acceptance stops on first error and rejects missing lineage or synthetic results',async()=>{
  for(const change of [(v:any)=>v.ok=false,(v:any)=>v.childContextId=v.callerContextId,(v:any)=>v.result.provenance.synthetic=true]){
    const f=runner(change),report=await validateCarousel(POST_ID,f.run);expect(report.passed).toBe(false);expect(f.calls).toHaveLength(1);
  }
});
test('acceptance rejects duplicate second-page items and never executes nextCommand',async()=>{
  const f=runner((v,args)=>{if(args.includes('--after'))v.result.data.items[0].id='18000000000000011';v.result.data.pagination.nextCommand='PRIVATE_EXECUTABLE';});
  const report=await validateCarousel(POST_ID,f.run);expect(report.failureCode).toBe('CHILD_DUPLICATED_OR_INVALID');expect(f.calls).toHaveLength(2);expect(f.calls.flat()).not.toContain('PRIVATE_EXECUTABLE');
});
