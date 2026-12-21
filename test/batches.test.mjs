import test from 'node:test';import assert from 'node:assert/strict';
import {mkdtemp,rm,readFile} from 'node:fs/promises';import {tmpdir} from 'node:os';import {join} from 'node:path';
import {LibraryStore} from '../src/store.mjs';import {ResearchQueue} from '../src/queue.mjs';import {BatchController} from '../src/batches.mjs';
const wait=ms=>new Promise(r=>setTimeout(r,ms));
async function until(fn,queue){for(let i=0;i<600;i++){queue?.tick();if(fn())return;await wait(5);}assert.fail('Timed out');}
const answers=Object.fromEntries(['what','why','next'].map(k=>[k,{bullets:['This is a synthetic test.','No real video was processed.'],explanation:'Synthetic longer explanation.'}]));
async function setup(t,{cap=0.1,processor}={}){const root=await mkdtemp(join(tmpdir(),'research-batch-'));const store=new LibraryStore(':memory:');store.import(Array.from({length:30},(_,i)=>({shortcode:'test'+String(i).padStart(3,'0'),url:`https://www.instagram.com/p/test${String(i).padStart(3,'0')}/`,title:'Synthetic input',collections:[i<26?'Pennywise':'Personafy']})));let controller,calls=0;const queue=new ResearchQueue(store,processor||(async job=>{try{return {status:'needs_analysis',result:await controller.analyze({job,transcript:'Synthetic test text. Synthetic source text explains a useful technique with enough content for analysis.'})};}catch{return {status:'needs_analysis',result:{summary:'Analysis unavailable'}};}}),{minIntervalMs:0});controller=new BatchController({store,queue,dataRoot:root,apiKey:'stand-in-key',fetcher:async()=>{calls++;return Response.json({usage:{prompt_tokens:10,completion_tokens:20},choices:[{message:{content:JSON.stringify({summary:'Synthetic research',answers,recommendations:[]})}}]});}});t.after(async()=>{await queue.stop();controller.end();await controller.pendingWrite;store.close();await rm(root,{recursive:true,force:true});});return {store,queue,controller,calls:()=>calls,cap};}
test('batch starts only on explicit action, defaults to ten, and has no cap or approval step',async t=>{const x=await setup(t);assert.equal(x.queue.active.size,0);assert.equal((await x.controller.status()).costUSD,0);assert.equal(x.calls(),0);for(const size of [1,4,26])await assert.rejects(x.controller.start({size}));await x.controller.start();assert.equal(x.queue.ids.size,10);await until(()=>!x.queue.running&&!x.queue.active.size,x.queue);assert.equal(x.calls(),10);assert.equal((await x.controller.status()).active,false);});
test('25-video collection batch stays sequential, tracks cost and excludes other collections',async t=>{const x=await setup(t);await x.controller.start({size:25,collection:'Pennywise'});await assert.rejects(x.controller.start({size:3}));await until(()=>!x.queue.running&&!x.queue.active.size,x.queue);assert.equal(x.calls(),25);assert.equal(x.queue.status().done,25);assert.equal(x.queue.status().concurrency,1);assert.ok((await x.controller.status()).costUSD>0);assert.ok(x.store.list().filter(v=>v.collections.includes('Personafy')).every(v=>v.attempts===0));assert.equal(JSON.parse(await readFile(x.controller.current.file)).mode,'tracking');});
test('Stop finishes the current synthetic job without starting the next',async t=>{let finish;const x=await setup(t,{processor:()=>new Promise(r=>{finish=r;})});await x.controller.start({size:5});await until(()=>!!finish);x.controller.stop();assert.equal(x.queue.status().active,1);finish({status:'needs_analysis',result:{summary:'Done'}});await until(()=>!x.queue.active.size);assert.equal(x.queue.status().done,1);assert.equal(x.store.list().filter(v=>v.attempts>0).length,1);assert.equal((await x.controller.status()).active,false);});
test('delay is measured after finishing and ETA/progress are populated',async()=>{const store=new LibraryStore(':memory:');store.import(['aaa','bbb','ccc'].map(id=>({shortcode:id,url:`https://www.instagram.com/p/${id}/`})));let clock=0;const q=new ResearchQueue(store,async()=>({status:'needs_analysis',result:{}}),{minIntervalMs:20000,now:()=>clock});try{q.start(3);await until(()=>q.status().done===1);clock=19999;q.tick();assert.equal(store.list().filter(v=>v.attempts).length,1);assert.ok(q.status().estimatedSecondsLeft>0);clock=20000;q.tick();await until(()=>q.status().done===2);}finally{await q.stop();store.close();}});
test('failed request stops without a paid retry and reports unknown usage',async t=>{const x=await setup(t);let calls=0;x.controller.fetcher=async()=>{calls++;throw Error('Stand-in failure');};await x.controller.start({size:3});await until(()=>!x.queue.running&&!x.queue.active.size,x.queue);assert.equal(calls,1);assert.equal((await x.controller.status()).unknownUsage,true);assert.match(x.queue.status().stopReason,/failed/);});
import {createApp} from '../src/server.mjs';
test('dashboard start needs local CSRF but no paid approval, and stop finishes active work',async t=>{let finish;const x=await setup(t,{processor:()=>new Promise(r=>{finish=r;})});const server=createApp({store:x.store,queue:x.queue,batches:x.controller});await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;try{const state=await(await fetch(base+'/api/state')).json();assert.equal(state.paidApproval,false);const post=(path,body,token=state.csrf)=>fetch(base+path,{method:'POST',headers:{origin:base,'content-type':'application/json','x-research-token':token},body:JSON.stringify(body)});assert.equal((await post('/api/start',{size:5,collection:'Personafy'},'bad')).status,403);assert.equal(x.queue.active.size,0);assert.equal((await post('/api/start',{size:5,collection:'Personafy'})).status,200);await until(()=>!!finish);assert.equal(x.queue.ids.size,4);await post('/api/stop',{});assert.equal(x.queue.active.size,1);finish({status:'needs_analysis',result:{summary:'Synthetic'}});await until(()=>!x.queue.active.size);assert.equal(x.calls(),0);}finally{if(finish)finish({status:'needs_analysis',result:{}});await new Promise(r=>server.close(r));}});

// Local batches must work with no paid credentials and stay within the chosen collection.
test('local batch previews and processes only selected posts without DeepSeek',async t=>{
 const {controller,queue,store,calls}=await setup(t,{processor:async()=>({
  status:'needs_analysis',result:{summary:'Local summary saved'}
 })});
 controller.local=true;
 controller.apiKey=undefined;
 const selection={size:3,collection:['Personafy']};
 const preview=controller.prepareBatch(selection);
 assert.equal(preview.count,3);
 assert.equal(preview.estimatedUSD,0);
 assert.throws(()=>controller.prepareBatch({size:3,collection:['Empty']}),/No waiting/);
 await controller.start(selection);
 await until(()=>!queue.running&&!queue.active.size,queue);
 const status=await controller.status();
 assert.equal(status.done,3);
 assert.equal(status.total,3);
 assert.ok(status.posts.every(post=>post.collections.includes('Personafy')&&post.label==='Local summary'));
 assert.equal(store.list().filter(v=>v.status==='pending').length,27);
 await assert.rejects(controller.analyze({}),/unavailable in local mode/);
 assert.equal(calls(),0);
});

// Exercise the same two HTTP requests made by Start batch, with an in-memory library.
test('Acer local preview and start routes accept a local queue only',async t=>{
 const {createApp}=await import('../src/server.mjs');
 const {store,queue,controller,calls}=await setup(t,{processor:async()=>({status:'completed',result:{summary:'Example',provenance:{provider:'local'}}})});
 const server=createApp({store,queue,batches:controller,researchProvider:'local',localAIEnabled:true});
 await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve));
 const origin='http://127.0.0.1:'+server.address().port;
 try{
  const {csrf}=await (await fetch(origin+'/api/state')).json();
  const send=path=>fetch(origin+path,{method:'POST',headers:{origin,'x-research-token':csrf,'content-type':'application/json'},body:JSON.stringify({size:3,collection:['Personafy']})});
  assert.equal((await send('/api/start')).status,400);
  controller.local=true;
  controller.apiKey=undefined;
  const preview=await send('/api/batch/preview');
  assert.equal(preview.status,200);
  assert.equal((await preview.json()).estimatedUSD,0);
  assert.equal(queue.running,false);
  assert.equal((await send('/api/start')).status,200);
  await until(()=>!queue.running&&!queue.active.size,queue);
  // Failed posts also count as finished, so verify the individual outcomes.
  const result=await controller.status();
  assert.equal(result.done,3);
  assert.ok(result.posts.every(post=>post.label==='Done'));
  assert.equal(store.list().filter(video=>video.status==='completed').length,3);
  assert.equal(calls(),0);
 }finally{
  await server.maintenanceClose();
  await new Promise(resolve=>server.close(resolve));
 }
});
