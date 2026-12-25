import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,mkdir} from 'node:fs/promises';
import {tmpdir} from 'node:os';import {readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {ResearchQueue} from '../src/queue.mjs';
import {LibraryStore} from '../src/store.mjs';
import {BatchController} from '../src/batches.mjs';
import {retainedInput,analysisFingerprint} from '../src/ready-analysis.mjs';

const result=()=>({status:'completed',result:{summary:'Synthetic example',provenance:{provider:'local'}}});
const turn=()=>new Promise(resolve=>setImmediate(resolve));
async function drain(queue){
  for(let i=0;i<500&&(queue.running||queue.active.size);i++){
    queue.tick();
    await new Promise(resolve=>setTimeout(resolve,3));
  }
  assert.equal(queue.active.size,0);
  assert.equal(queue.running,false);
}
function library(t){
  const db=new LibraryStore(':memory:');
  db.import([1,2,3].map(i=>({shortcode:'sample'+i,url:'https://www.instagram.com/p/sample'+i+'/',title:'Example '+i,collections:['Example']})));
  t.after(()=>db.close());
  return db;
}

// Advance a fake clock so the comparison does not depend on machine speed.
test('three prepared jobs take two simulated seconds instead of 43, without duplicate claims',async t=>{
  for(const fast of [false,true]){
    const store=library(t);
    const starts=[],pending=[];
    let clock=0;
    const queue=new ResearchQueue(store,job=>new Promise(resolve=>{
      starts.push([job.id,clock]);pending.push(()=>resolve(result()));
    }),{now:()=>clock,minIntervalMs:20000,concurrency:fast?2:1,readyInput:fast?()=>true:null});
    queue.start(3);
    try{
      await turn();
      while(queue.running&&clock<50000){
        assert.ok(queue.active.size<=(fast?2:1));
        clock+=1000;
        pending.splice(0).forEach(f=>f());
        await turn();queue.tick();await turn();
      }
      assert.deepEqual(starts.map(x=>x[1]),fast?[0,0,1000]:[0,21000,42000]);
      assert.equal(new Set(starts.map(x=>x[0])).size,3);
      assert.equal(clock,fast?2000:43000);
    }finally{queue.pause();pending.forEach(f=>f());await turn();}
  }
});

test('a ready post runs during a cooldown but the next network acquisition waits',async t=>{
  let clock=0;
  const runs=[];
  const queue=new ResearchQueue(library(t),async(job,signal,gate)=>{
    runs.push([job.id,clock]);gate.acquired();return result();
  },{readyInput:id=>id==='sample2',concurrency:2,now:()=>clock,minIntervalMs:20000});
  try{
    queue.start(3);await turn();
    clock=19999;queue.tick();await turn();
    assert.deepEqual(runs,[['sample1',0],['sample2',0]]);
    clock=20000;queue.tick();await turn();
    assert.deepEqual(runs.at(-1),['sample3',20000]);
  }finally{await queue.stop();}
});

test('shutdown refuses late results from both workers',async t=>{
  const store=library(t);
  const queue=new ResearchQueue(store,(job,signal)=>new Promise(resolve=>signal.addEventListener('abort',()=>resolve(result()))),
    {concurrency:2,readyInput:()=>true});
  queue.start(3);await turn();await queue.stop();
  assert.ok(store.list().every(v=>v.status==='pending'&&!v.result));
});

test('retained files, changed evidence, changed models and explicit reanalysis',async t=>{
  const root=await mkdtemp(join(tmpdir(),'ready-file-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  await mkdir(join(root,'sample1'));
  const path=join(root,'sample1','input.mp4');
  assert.equal(retainedInput(root,'sample1'),false);
  await writeFile(path,'synthetic');
  assert.equal(retainedInput(root,'sample1'),true);
  const input={job:library(t).get('sample1'),frames:[{path}],transcript:'one'};
  const controller=new BatchController({store:{},queue:{},local:true});
  controller.current={paid:[]};
  let calls=0;
  const analyze=async()=>{calls++;return result().result;};
  input.job.result=await controller.localAnalysis(input,analyze,'small');
  assert.equal((await controller.localAnalysis(input,analyze,'small')).reused,true);
  assert.equal(calls,1);
  controller.current.force=true;
  await controller.localAnalysis(input,analyze,'small');
  assert.equal(calls,2);
  const key=input.job.result.analysisKey;
  assert.notEqual(await analysisFingerprint(input,'other'),key);
  assert.notEqual(await analysisFingerprint({...input,transcript:'two'},'small'),key);
  await writeFile(path,'different');
  assert.notEqual(await analysisFingerprint(input,'small'),key);
});

test('failed-only runs preserve successful and untouched records',async t=>{
  const store=library(t);
  store.finish('sample1',result());
  store.finish('sample2',{status:'failed',result:{analysisFailure:'Example'}});
  const before=store.get('sample1');
  const queue=new ResearchQueue(store,async()=>result(),{minIntervalMs:0});
  const dataRoot=await mkdtemp(join(tmpdir(),'retry-only-'));
  const batch=new BatchController({queue,store,dataRoot,local:true});
  try{
    const options={failedOnly:true,size:3};
    const preview=batch.prepareBatch(options);
    assert.equal(preview.count,1);
    await batch.start({...options,confirmed:true,token:preview.token});
    await drain(queue);
    assert.deepEqual(store.get('sample1'),before);
    assert.equal(store.get('sample2').status,'completed');
    assert.equal(store.get('sample3').status,'pending');
  }finally{await queue.stop();await batch.pendingWrite;await rm(dataRoot,{recursive:true,force:true});}
});

test('split requires fresh approval, sends only one text request and rejects replay',async t=>{
  const store=library(t);
  const dataRoot=await mkdtemp(join(tmpdir(),'split-only-'));
  const sent=[];
  let batch;
  const queue=new ResearchQueue(store,async(job,signal)=>{
    const answer=await batch.localAnalysis({job,signal,frames:[],transcript:'A synthetic tutorial with enough text to analyze. Plant tomatoes in warm soil after the last frost and water the roots thoroughly.'},async()=>result().result,'local');
    return {status:'completed',result:answer};
  },{readyInput:()=>true,concurrency:2});
  batch=new BatchController({queue,store,dataRoot,local:true,apiKey:'fixture',fetcher:async(url,{body})=>{
    sent.push(JSON.parse(body));
    return Response.json({usage:{prompt_tokens:100,completion_tokens:20},choices:[{message:{content:JSON.stringify({summary:'Synthetic result',answers:Object.fromEntries(['what','why','next'].map(k=>[k,{bullets:['Use good soil.','Water the roots.'],explanation:'Example.'}])),recommendations:[]})}}]});
  }});
  try{
    const options={size:3,split:true};
    const preview=batch.prepareBatch(options);
    assert.equal(preview.estimatedUSD,0.01);
    assert.deepEqual(preview.paidTitles,['Example 2']);
    await assert.rejects(batch.start(options),/approval/);
    const approved={...options,token:preview.token,confirmed:true};
    await assert.rejects(batch.start({...approved,force:true}),/approval/);
    await batch.start(approved);await drain(queue);
    assert.equal(sent.length,1);
    const content=JSON.parse(sent[0].messages[1].content);
    assert.deepEqual(content.projectContext,{});
    assert.deepEqual(content.collections,[]);
    assert.equal(content.sourceUrl,store.get('sample2').url);
    assert.ok(store.list().every(v=>v.status==='completed'));
    await assert.rejects(batch.start(approved));
  }finally{await queue.stop();await batch.pendingWrite;await rm(dataRoot,{recursive:true,force:true});}
});

// 25 Dec 2026 (owner): DeepSeek can be picked for the whole batch, with the same price check and per-post limit.
test('DeepSeek can be chosen for every post, never for an unknown choice, and local stays free',async t=>{
  const batch=new BatchController({queue:{active:new Set()},store:library(t),dataRoot:tmpdir(),local:true,apiKey:'fixture'});
  const all=batch.prepareBatch({size:3,split:'all'});
  assert.deepEqual(all.paidTitles,['Example 1','Example 2','Example 3']);
  assert.equal(all.estimatedUSD,0.03);
  assert.equal(batch.prepareBatch({size:3}).estimatedUSD,0);
  assert.throws(()=>batch.prepareBatch({size:3,split:'everything'}),/Choose local/);
  // An approval for every other post cannot be used to send them all.
  const half=batch.prepareBatch({size:3,split:true});
  await assert.rejects(batch.start({size:3,split:'all',token:half.token,confirmed:true}),/approval/);
});

test('the page offers local, mixed and DeepSeek analysis, with local first',async()=>{
  const page=await readFile(new URL('../public/index.html',import.meta.url),'utf8');
  const select=page.match(/<select id="analysis-engine"[\s\S]*?<\/select>/)?.[0]||'';
  assert.deepEqual([...select.matchAll(/value="([^"]*)"/g)].map(m=>m[1]),['local','alternate','all']);
});

// A later edit or stop must win over a slow worker.
test('membership changes invalidate a running result without another dispatch',async t=>{
  const store=library(t);
  let finish;
  const queue=new ResearchQueue(store,()=>new Promise(resolve=>{finish=resolve;}),{readyInput:()=>true});
  queue.start(1,new Set(['sample1']));
  await turn();
  store.import([{shortcode:'sample1',url:store.get('sample1').url,collections:['Changed']}]);
  finish(result());await drain(queue);
  assert.equal(store.get('sample1').status,'pending');
  assert.equal(store.get('sample1').result,null);
});

test('stopping a split before analysis prevents an outstanding external request',async t=>{
  const store=library(t);
  const dataRoot=await mkdtemp(join(tmpdir(),'stop-split-'));
  let calls=0,release;
  const gate=new Promise(resolve=>{release=resolve;});
  const queue=new ResearchQueue(store,async(job,signal)=>{
    await gate;
    await batch.localAnalysis({job,signal,frames:[],transcript:'A useful synthetic transcript about planning a garden and watering plants regularly.'},async()=>result().result,'test');
    return result();
  },{readyInput:()=>true,concurrency:2});
  const batch=new BatchController({queue,store,dataRoot,local:true,apiKey:'fixture',fetcher:async()=>{calls++;throw Error('Unexpected request');}});
  try{
    const options={size:3,split:true};
    const preview=batch.prepareBatch(options);
    await batch.start({...options,token:preview.token,confirmed:true});
    batch.stop();release();await drain(queue);
    assert.equal(calls,0);
    assert.equal(store.get('sample3').status,'pending');
  }finally{release();await queue.stop();await batch.pendingWrite;await rm(dataRoot,{recursive:true,force:true});}
});
