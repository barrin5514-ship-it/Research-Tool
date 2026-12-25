import {randomUUID,createHash} from 'node:crypto';
import {createDeepSeekResearch,DEEPSEEK_ENDPOINT} from './deepseek.mjs';
import {budgetedFetch,writeBudget} from './deepseek-budget.mjs';
import {readFile} from 'node:fs/promises';

// Only explicitly selected, previewed posts can use the optional text-only worker.
export const callLimit=0.01;
export function planFor(videos,options){
  // split: true sends every other post to DeepSeek, 'all' sends every post, and nothing sends none.
  if(options.split&&options.split!==true&&options.split!=='all')throw Error('Choose local, mixed or DeepSeek analysis.');
  const paid=options.split==='all'?[...videos]:options.split===true?videos.filter((_,index)=>index%2===1):[];
  const snapshot=videos.map(({id,url,title,collections,updated_at,status})=>({id,url,title,collections,updated_at,status}));
  const fingerprint=createHash('sha256').update(JSON.stringify([snapshot,options.split||false,!!options.failedOnly,!!options.force,...(options.resort?['resort']:[])])).digest('hex');
  return {token:randomUUID(),fingerprint,paid,expires:Date.now()+600000};
}

export function validatePlan(plan,expected,options){
  if(!plan||plan.expires<Date.now()||options.confirmed!==true||options.token!==plan.token||plan.fingerprint!==expected.fingerprint)
    throw Error('The selection or approval changed. Preview this batch again.');
}

// Serialize only reservations and usage writes. Different files may run concurrently.
export function splitAnalyzer(batch,{apiKey,fetcher,onUsage,store}){
  let writes=Promise.resolve();
  const lock=fn=>{
    const next=writes.then(fn);
    writes=next.catch(()=>{});
    return next;
  };
  const attempted=new Set();
  return async input=>{
    const id=input.job.id;
    const approved=batch.paid.find(item=>item.id===id);
    const check=()=>{
      input.signal?.throwIfAborted();
      const current=store.get(id);
      if(!approved||!batch.budget.active||batch.stopped||!current||current.status!=='running'||
          current.url!==approved.url||current.title!==approved.title||
          JSON.stringify(current.collections)!==JSON.stringify(approved.collections)||current.updated_at!==input.job.updated_at||store.isExcluded(current))
        throw Error('The approved post is no longer available.');
    };
    check();
    const analyze=createDeepSeekResearch({
      apiKey,approved:true,
      // Sorting needs the owner's categories. They are sent only with Gemini's description, and kept short to stay under the price limit.
      getProjects:()=>input.videoNotes?store.activeProjects().map(p=>({...p,profile:null,description:p.description.slice(0,400)})):[],autoApplyPlans:false,retryOnInvalid:false,
      fetcher:async(target,options)=>{
        const body=JSON.parse(options.body);
        if(target!==DEEPSEEK_ENDPOINT||body.model!=='deepseek-flash'||body.max_tokens!==1200||
            typeof body.messages[1].content!=='string'||attempted.has(id)||
            (Buffer.byteLength(options.body)+2048)*0.30/1e6+1200*1.20/1e6>callLimit)
          throw Error('Request outside the approved text-only limit.');
        attempted.add(id);
        // Save the reservation before dispatch. No retry or automatic provider fallback.
        await lock(async()=>{
          check();
          await budgetedFetch(batch.file,async()=>{})(target,options);
        });
        check();
        return fetcher(target,options);
      },
      onUsage:async record=>{
        await lock(async()=>{
          const ledger=JSON.parse(await readFile(batch.file,'utf8'));
          const request=ledger.requests.find(r=>r.id===id);
          if(request&&record.usage)request.usage=record.usage;
          await writeBudget(batch.file,ledger);
        });
        await onUsage(record);
      }
    });
    // No image, audio or prior owner decision goes to this worker.
    return analyze({...input,frames:[],job:{...input.job,collections:input.videoNotes?input.job.collections:[]}});
  };
}
