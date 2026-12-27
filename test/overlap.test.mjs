// The next video downloads while the current one is analyzed (owner, 25 Dec 2026). Made-up clips and answers only; nothing leaves this computer.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFile,mkdir,mkdtemp,readdir,readFile,rm,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {ResearchQueue} from '../src/queue.mjs';
import {LibraryStore} from '../src/store.mjs';
import {processVideo} from '../src/processor.mjs';
import {createInstagramPace} from '../src/instagram-pace.mjs';
import {retainedInput} from '../src/ready-analysis.mjs';

const NOTES={summary:'A made-up clip.',topic:'Test',speech:'spoken words',onScreen:[],onScreenText:['ON SCREEN']};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
async function until(check){for(let i=0;i<400;i++){if(check())return;await pause(10);}assert.fail('Waited too long.');}
function library(t,count=3){
  const store=new LibraryStore(':memory:');t.after(()=>store.close());
  store.import(Array.from({length:count},(_,i)=>({shortcode:'sample'+(i+1),url:'https://www.instagram.com/p/sample'+(i+1)+'/',title:'Example',collections:['Example']})));
  return store;
}
async function folder(t,{audio=false}={}){
  const root=await mkdtemp(join(resolve('.'),'.processor-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const clip=join(root,'clip.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=white:s=64x64:r=5',...(audio?['-f','lavfi','-i','sine=440']:[]),'-t','1','-pix_fmt','yuv420p','-y',clip],{windowsHide:true});
  const keep=async id=>{const dir=join(root,'retained-media',id);await mkdir(dir,{recursive:true});await copyFile(clip,join(dir,'input.mp4'));};
  return {root,clip,keep,options:{scratchRoot:join(root,'scratch'),thumbnailRoot:join(root,'thumbs')}};
}
const cobalt=(bytes,log=()=>{})=>async(url,options)=>{if(options.method==='POST'){log('cobalt');return Response.json({status:'tunnel',url:'http://127.0.0.1:9100/tunnel?id=x'});}return new Response(bytes,{headers:{'content-type':'video/mp4'}});};

test('a download overlaps an analysis, but never two of the same step',async t=>{
  const store=library(t),live={download:0,analysis:0},most={download:0,analysis:0};let overlapped=false;
  const step=async name=>{live[name]++;most[name]=Math.max(most[name],live[name]);if(live.download&&live.analysis)overlapped=true;/* The queue looks for work every quarter second. */await pause(name==='analysis'?400:30);live[name]--;};
  const queue=new ResearchQueue(store,async(job,signal,gate)=>{await step('download');gate.acquired();await gate.analysisTurn();await step('analysis');return {status:'needs_analysis',result:{summary:'x'}};},{concurrency:2,minIntervalMs:0});
  t.after(()=>queue.stop());queue.start(3);
  await until(()=>!queue.running);
  assert.deepEqual(most,{download:1,analysis:1});assert.equal(overlapped,true);
  assert.ok(store.list().every(v=>v.status==='needs_analysis'));
});

test('when the Gemini limit is reached, a video already waiting for its turn is not sent to Gemini',async t=>{
  const store=library(t,2),x=await folder(t),asked=[];await x.keep('sample1');await x.keep('sample2');
  const queue=new ResearchQueue(store,(job,signal,gate)=>processVideo(job,{...x.options,signal,...gate,analyze:async()=>({summary:'x'}),
    watchVideo:async({job})=>{asked.push(job.id);await pause(300);throw Object.assign(Error('The free Gemini limit is used up.'),{code:'GEMINI_DAILY_LIMIT'});}}),{concurrency:2,minIntervalMs:0,readyInput:()=>true});
  t.after(()=>queue.stop());queue.start(2);
  await until(()=>!queue.running&&!queue.active.size);
  assert.equal(asked.length,1);
  assert.ok(store.list().every(v=>v.status==='pending'));
  assert.match(queue.status().stopReason,/limit/);
});

test('after Stop, a downloaded video goes back in the queue with its file and caption, and is not downloaded again',async t=>{
  const store=library(t,2),x=await folder(t),bytes=await readFile(x.clip),log=[];let release;
  let hold=new Promise(r=>{release=r;});
  const queue=new ResearchQueue(store,(job,signal,gate)=>processVideo(job,{...x.options,signal,...gate,fetcher:cobalt(bytes,()=>log.push('download '+job.id)),
    readMetadata:async()=>{log.push('page '+job.id);return {caption:'Real caption for '+job.id};},
    analyze:async()=>{await hold;return {summary:'Finished.'};}}),{concurrency:2,minIntervalMs:0,readyInput:id=>retainedInput(join(x.root,'retained-media'),id)});
  t.after(()=>{release();return queue.stop();});queue.start(2);
  await until(()=>queue.turns.length===1);
  queue.pause();release();
  await until(()=>!queue.active.size);
  const [waiting]=store.list().filter(v=>v.status==='pending');
  assert.equal(store.list().filter(v=>v.status==='needs_analysis'||v.status==='completed').length,1);
  assert.ok((await stat(join(x.root,'retained-media',waiting.id,'input.mp4'))).size>0);
  log.length=0;queue.start(1);await until(()=>!queue.running&&!queue.active.size);
  assert.deepEqual(log,[]);
  assert.equal(store.get(waiting.id).result.caption,'Real caption for '+waiting.id);
  // This tool made the kept copy, so it is cleaned up once the video is finished.
  assert.deepEqual(await readdir(join(x.root,'retained-media')),[]);
  assert.deepEqual(await readdir(join(x.root,'scratch')),[]);
});

test('every Instagram request of one video is at least 20 seconds after the one before',async t=>{
  const x=await folder(t),at=[];let clock=0;
  const pace=createInstagramPace({now:()=>clock,wait:async ms=>{clock+=ms;}});
  const ask=async()=>{await 0;at.push(clock);clock+=1000;};
  await processVideo({id:'one',url:'https://www.instagram.com/p/one/',title:'x'},{...x.options,pace,
    fetcher:async()=>{await ask();return Response.json({status:'error',error:{code:'no'}});},
    acquireFallback:async({inputPath,rest})=>{await ask();await rest();await ask();await copyFile(x.clip,inputPath);return {bytes:(await stat(inputPath)).size,method:'yt-dlp'};},
    readMetadata:async()=>{await ask();return {caption:'x'};}});
  assert.equal(at.length,4);
  for(let i=1;i<at.length;i++)assert.ok(at[i]-at[i-1]>=20000,at.join());
});

test('Whisper and OCR run only for what Gemini did not give, and each step time is kept, also for a failed video',async t=>{
  const x=await folder(t,{audio:true}),calls=[];let times;
  const run=async(notes,analyze=async()=>({summary:'ok'}))=>{await x.keep('one');calls.length=0;return processVideo({id:'one',url:'https://www.instagram.com/p/one/',title:'x'},{...x.options,analyze,onTimings:v=>{times=v;},
    watchVideo:async()=>{if(!notes)throw Error('offline');await pause(20);return {notes};},
    nativeExtract:async({audioPath,frames})=>{calls.push([Boolean(audioPath),frames.length>0]);return {transcript:audioPath?'whisper words':null,ocr:frames.length?[{text:'OCR TEXT',timeSeconds:0}]:[],warnings:[],timings:{whisper:5,ocr:4}};}});};
  let done=await run(NOTES);
  assert.deepEqual(calls,[]);assert.equal(done.result.transcript,'spoken words');assert.equal(done.result.ocr[0].text,'ON SCREEN');
  assert.ok(times.gemini>=15);assert.ok('summary' in times);assert.equal(times.whisper,undefined);
  done=await run({...NOTES,speech:''});assert.deepEqual(calls,[[true,false]]);assert.equal(done.result.transcript,'whisper words');assert.equal(done.result.ocr[0].text,'ON SCREEN');
  done=await run({...NOTES,onScreenText:[]});assert.deepEqual(calls,[[false,true]]);assert.equal(done.result.transcript,'spoken words');assert.equal(done.result.ocr[0].text,'OCR TEXT');
  done=await run(null);assert.deepEqual(calls,[[true,true]]);assert.equal(times.whisper,5);
  done=await run(NOTES,async()=>{throw Error('provider down');});assert.equal(done.status,'failed');assert.ok('gemini' in times);
});

test('step times are saved per run and written in plain words',async t=>{
  const store=library(t),{stepTimes}=await import('../public/last-run.mjs');
  store.startStepTimes('run-a');store.addStepTimes('sample1',{download:8200,gemini:71000});store.addStepTimes('sample1',{applyPlans:3000});
  assert.deepEqual(store.stepTimes('run-a').sample1,{download:8200,gemini:71000,applyPlans:3000});
  assert.deepEqual(store.stepTimes('run-b'),{});
  assert.equal(stepTimes(store.stepTimes('run-a').sample1,{provider:'deepseek'}),'Download 8s · Gemini 1m 11s · Apply plans 3s · Not used: Page read, Whisper, OCR, DeepSeek summary, Waiting');
  assert.equal(stepTimes(null),'');
});

// The real file path and queue run here, with fake network and model responses.
test('preparing a batch keeps the full inputs pending and overlaps vision only with summary',async t=>{
  const {BatchController}=await import('../src/batches.mjs');
  const store=library(t),x=await folder(t),bytes=await readFile(x.clip);
  let downloads=0,watch=0,paid=0,active=0,overlap=false;
  const queue=new ResearchQueue(store,(job,signal,gate)=>processVideo(job,{
    ...x.options,...gate,signal,fetcher:cobalt(bytes,()=>downloads++),
    readMetadata:async()=>({caption:'Original caption'}),
    watchVideo:async({inputPath})=>{
      assert.deepEqual(await readFile(inputPath),bytes);
      watch++;
      if(active)overlap=true;
      return {notes:NOTES};
    },
    analyze:async()=>{
      paid++;
      assert.equal(++active,1);
      if(paid===1)await until(()=>watch>=2);
      active--;
      return {summary:'Finished.'};
    }
  }),{concurrency:2,overlapSummary:true,minIntervalMs:0,readyInput:id=>retainedInput(join(x.root,'retained-media'),id)});
  t.after(()=>queue.stop());
  const batches=new BatchController({store,queue});
  batches.prepareMedia({size:3});
  await until(()=>!queue.running&&!queue.active.size);
  assert.equal(queue.status().readyCount,3);
  // Each white test clip supplies its own cover before analysis.
  assert.equal((await readdir(x.options.thumbnailRoot)).length,3);
  assert.equal(batches.current,null);
  assert.equal(downloads,3);
  assert.equal(watch+paid,0);
  assert.ok(store.list().every(v=>v.status==='pending'&&!v.attempts&&!v.result));
  queue.start(3);
  await until(()=>!queue.running&&!queue.active.size);
  assert.equal(queue.status().lastPreparation.ready,3);
  assert.equal(downloads,3);
  assert.equal(watch,3);
  assert.equal(paid,3);
  assert.ok(overlap);
  assert.ok(store.list().every(v=>v.result?.caption==='Original caption'&&v.result.summary==='Finished.'));
});

// A bad first file should not leave anything that can be analyzed by mistake.
test('failed preparation cannot publish partial media or spend a retry',async t=>{
  const x=await folder(t),store=library(t,1);
  const queue=new ResearchQueue(store,(job,signal,gate)=>processVideo(job,{...x.options,signal,...gate,
    fetcher:cobalt(Buffer.from('not a real video'))}),{minIntervalMs:0});
  t.after(()=>queue.stop());
  queue.start(1,undefined,{prepareOnly:true});
  await until(()=>!queue.running);
  assert.equal(queue.status().readyCount,0);
  assert.equal(store.get('sample1').attempts,0);
  assert.deepEqual(await readdir(join(x.root,'retained-media')),[]);
});

// A late vision result must not start a paid request after Stop.
test('stop during overlapping vision leaves the next summary unspent',async t=>{
  const store=library(t,2);
  let summaries=0;
  const queue=new ResearchQueue(store,async(job,signal,gate)=>{
    await gate.analysisTurn();
    if(summaries)queue.pause();
    await gate.summaryTurn();
    summaries++;
    await pause(30);
    return {status:'completed',result:{summary:'ok'}};
  },{concurrency:2,overlapSummary:true,readyInput:()=>true});
  t.after(()=>queue.stop());
  queue.start(2);
  await until(()=>!queue.active.size);
  assert.equal(summaries,1);
  assert.equal(store.list().filter(v=>v.status==='pending').length,1);
});
