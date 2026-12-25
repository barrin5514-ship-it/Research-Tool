// Problems Codex found in the Gemini step on 25 Dec 2026. Each test failed before its fix.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LibraryStore} from '../src/store.mjs';
import {ResearchQueue} from '../src/queue.mjs';
import {BatchController} from '../src/batches.mjs';
import {GeminiLimitError} from '../src/gemini-video.mjs';
import {applySorting} from '../src/deepseek.mjs';

const NOTES={summary:'A pivot drill',onScreen:['A boxer pivots'],onScreenText:[],speech:'',topic:'boxing',takeaways:[],tools:[],people:[],products:[],unclear:[],confidence:'high'};
const old=()=>({summary:'Old result',recommendations:[],provenance:{provider:'deepseek'}});
const reply=body=>new Response(JSON.stringify({choices:[{finish_reason:'stop',message:{content:JSON.stringify({title:'t',summary:'New result',recommendations:[],...body})}}],usage:{prompt_tokens:1,completion_tokens:1}}),{status:200});
const good=async()=>reply({sorting:{category:'Tech',confidence:'high',reason:'A tool.'}});
async function setup(t,{local=true,gemini,fetcher=good}){
  const root=await mkdtemp(join(tmpdir(),'gemini-review-')),store=new LibraryStore(join(root,'library.sqlite'));
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  store.importPosts?.([]);
  for(const id of ['postaa','postbb','postcc'])store.db.prepare("INSERT INTO videos(id,url,title,status,created_at,updated_at) VALUES(?,?,?,'pending',1,1)").run(id,'https://www.instagram.com/p/'+id+'/',id);
  let batch;
  const queue=new ResearchQueue(store,async(job,signal)=>{
    let watched;
    try{watched=await batch.watchVideo({job,inputPath:'unused',signal});}catch(error){throw Object.assign(error,{stopBatch:error instanceof GeminiLimitError});}
    const input={job,signal,frames:[],transcript:'',ocr:[],...(watched?.notes?{videoNotes:watched.notes}:{})};
    const result=local?await batch.localAnalysis(input,async()=>({summary:'local',provenance:{provider:'local'}}),'local'):{summary:'New result',recommendations:[],provenance:{provider:'deepseek'}};
    return {status:'needs_analysis',result:{...result,...(watched?.notes?{videoNotes:watched.notes}:{})}};
  },{readyInput:()=>true,concurrency:1});
  batch=new BatchController({queue,store,dataRoot:join(root,'batches'),local,apiKey:'fixture',gemini,fetcher});
  const settle=async()=>{for(let i=0;i<500&&(queue.running||queue.active.size);i++){queue.tick();await new Promise(r=>setTimeout(r,3));}await batch.pendingWrite;};
  const run=async options=>{const preview=batch.prepareBatch(options);await batch.start({...options,token:preview.token,confirmed:true});await settle();return preview;};
  return {store,queue,batch,run,settle};
}

test('a stopped re-sort puts unfinished posts back as finished, and the next re-sort carries on',async t=>{
  let full=true,asked=0;
  const x=await setup(t,{gemini:async()=>{if(++asked>1&&full)throw new GeminiLimitError('GEMINI_DAILY_LIMIT','Used up.');return {notes:NOTES};}});
  for(const id of ['postaa','postbb','postcc'])x.store.finish(id,{status:'needs_analysis',result:old()});
  await x.run({size:3,resort:true,split:'all'});
  assert.deepEqual(x.store.list().map(v=>v.status),['needs_analysis','needs_analysis','needs_analysis']);
  assert.equal(x.store.list().filter(v=>v.result.summary==='Old result').length,2);
  full=false;assert.equal((await x.run({size:3,resort:true,split:'all'})).count,2);
  assert.ok(x.store.list().every(v=>v.result.sorting?.category==='Tech'));
});

test('a re-sort cut short by a restart is put back when the tool starts again',async t=>{
  const x=await setup(t,{gemini:async()=>({notes:NOTES})});
  x.store.finish('postaa',{status:'completed',result:{...old(),provenance:{provider:'deepseek'}}});
  x.store.requeueFinished(['postaa']);x.store.claim(Date.now(),new Set(['postaa']));
  x.store.recover();
  assert.equal(x.store.get('postaa').status,'completed');assert.equal(x.store.get('postbb').status,'pending');
});

test('failing again and again never loses the last good result',async t=>{
  const x=await setup(t,{gemini:async()=>({notes:NOTES})});
  x.store.finish('postaa',{status:'needs_analysis',result:old()});
  for(const why of ['First failure.','Second failure.','Third failure.']){
    x.store.finish('postaa',{status:'failed',result:{summary:'',analysisFailure:why}});
    assert.equal(x.store.get('postaa').result.summary,'Old result');assert.equal(x.store.get('postaa').result.analysisFailure,why);
  }
});

test('a post is filed only under the category DeepSeek chose',()=>{
  const raw={sorting:{category:'New ideas',confidence:'high',reason:'A new idea.'},recommendations:[{project:'Tech',application:'Try it'}]};
  const result=applySorting({summary:'s',recommendations:[{project:'Tech',application:'Try it'}]},raw,['Tech']);
  assert.deepEqual(result.recommendations.map(r=>r.project),['New ideas']);
});

test('changing the projects means the post is sorted again, not reused',async t=>{
  let calls=0;
  const x=await setup(t,{gemini:async()=>({notes:NOTES}),fetcher:async()=>{calls++;return good();}});
  const again=()=>x.store.db.exec("UPDATE videos SET status='pending' WHERE id='postaa'");
  x.store.db.exec("DELETE FROM videos WHERE id<>'postaa'");
  await x.run({size:3,split:'all'});again();await x.run({size:3,split:'all'});assert.equal(calls,1);
  const tech=x.store.projects().find(p=>p.name==='Tech');x.store.saveProject({id:tech.id,name:'Tech',description:'Something else now.'});
  again();await x.run({size:3,split:'all'});assert.equal(calls,2);
});

test('with DeepSeek as the main method, Google gets a video only after a preview that says so',async t=>{
  let watched=0;
  const x=await setup(t,{local:false,gemini:async()=>{watched++;return {notes:NOTES};}});
  await x.batch.start({size:3});await x.settle();assert.equal(watched,0);
  x.store.db.exec("UPDATE videos SET status='pending'");
  const preview=await x.run({size:3});
  assert.match(preview.note,/Google receives the video file/);assert.equal(watched,3);
  x.store.db.exec("UPDATE videos SET status='pending'");
  const single=x.batch.prepareSingle('postaa');assert.match(single.note,/Google receives the video file/);
  await x.batch.confirmSingle({token:single.token,confirmed:true});await x.settle();assert.equal(watched,4);
});
