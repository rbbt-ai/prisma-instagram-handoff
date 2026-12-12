// Prepared acceptance helper. Importing this module never makes a live call.
import { APP_ID, ACCOUNT_ID, USERNAME, API_VERSION } from '../src/contract.ts';
import { runRavi, type CommandRunner } from '../src/ravi-port.ts';

export async function validateCarousel(postId: string, run: CommandRunner = runRavi) {
  const started = Date.now();
  const report = { passed:false, checks:[] as {page:number;returned:number;requests:number}[], requests:0, failureCode:null as string|null, rawContentStored:false };
  const requireValue = (v:unknown,code:string) => { if(!v) throw Error(code); };
  const seen = new Set<string>(); let after: string|undefined;
  try {
    requireValue(/^\d{8,30}$/.test(postId),'INVALID_ARGUMENT');
    for(let page=1;page<=2;page++) {
      const args=[APP_ID,'media','children',postId,'--limit','3',...(after?['--after',after]:[]),'--json'];
      const response=await run(args);
      let outer:any;try {outer=JSON.parse(response.stdout);}catch {throw Error('INVALID_ROUTER_JSON');}
      const e=outer.result,p=e?.provenance,d=e?.data;
      requireValue(response.exitCode===0 && outer.ok===true && e?.success===true,'ALIAS_FAILED');
      requireValue(e.app===APP_ID && e.account===USERNAME && e.op==='media.children','IDENTITY_INVALID');
      requireValue(typeof outer.childContextId==='string' && typeof outer.callerContextId==='string' && outer.childContextId!==outer.callerContextId,'CHILD_CONTEXT_INVALID');
      const begin=Date.parse(p?.collectionStartedAt),end=Date.parse(p?.collectedAt);
      requireValue(p?.provider==='meta' && p.synthetic!==true && p.account===USERNAME && p.accountId===ACCOUNT_ID && p.apiVersion===API_VERSION && p.period==='current_at_collection' && begin>=started-5000 && begin<=end && end<=Date.now()+60000 && Number.isInteger(p.requests) && p.requests>=3 && p.requests<=6,'PROVENANCE_INVALID');
      requireValue(d?.postId===postId && d.parentType==='CAROUSEL_ALBUM' && Array.isArray(d.items) && d.items.length===(page===1?3:1),'CAROUSEL_SAMPLE_CHANGED');
      for(const item of d.items){requireValue(typeof item.id==='string' && /^\d{8,30}$/.test(item.id) && item.id!==postId && ['IMAGE','VIDEO'].includes(item.type) && !seen.has(item.id),'CHILD_DUPLICATED_OR_INVALID');seen.add(item.id);}
      const next=d.pagination;
      requireValue(next?.limit===3 && next.returned===d.items.length && next.hasMore===(page===1),'PAGINATION_INVALID');
      if(page===1){requireValue(typeof next.nextCursor==='string' && /^[A-Za-z0-9_=+\/-]{1,2048}$/.test(next.nextCursor),'PAGINATION_INVALID');after=next.nextCursor;}
      else requireValue(next.nextCursor===null && next.nextCommand===null,'PAGINATION_INVALID');
      report.requests+=p.requests;report.checks.push({page,returned:d.items.length,requests:p.requests});
    }
    requireValue(seen.size===4,'CAROUSEL_SAMPLE_CHANGED');report.passed=true;
  } catch(error) {
    const code=error instanceof Error?error.message:'';
    report.failureCode=/^[A-Z][A-Z0-9_]{0,63}$/.test(code)?code:'VALIDATION_FAILED';
  }
  return report;
}
