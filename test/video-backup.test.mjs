// Owner, 25 Dec 2026: when Gemini cannot watch a post, something else must watch it, and slideshows must be analyzed too.
// Made-up pictures and answers only; nothing leaves this computer and no model is started.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {copyFile,mkdir,mkdtemp,readdir,readFile,rm,stat} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {processVideo} from '../src/processor.mjs';
import {ResearchQueue} from '../src/queue.mjs';
import {LibraryStore} from '../src/store.mjs';
import {createLocalVideoWatcher,spokenWords,LocalVideoError} from '../src/local-video.mjs';
import {createLocalModel} from '../src/local-model.mjs';
import {retainedInput} from '../src/ready-analysis.mjs';
import {finishedWithoutGemini} from '../public/batch-preview.mjs';
import {BatchController} from '../src/batches.mjs';

const RAW={summary:'A made-up post about tidy cables.',onScreen:['A desk'],onScreenText:['CABLE TIPS','Extra'],speech:'made up by the model',topic:'desk',takeaways:[],tools:[],people:[],products:[],unclear:[],confidence:'medium'};
const NOTES={...RAW,speech:'',model:'qwen',backup:true};
async function setup(t){
  const root=await mkdtemp(join(resolve('.'),'.processor-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const make=(args,name)=>{const file=join(root,name);execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i',...args,'-y',file],{windowsHide:true});return file;};
  const picture=make(['color=white:s=1600x1600','-frames:v','1'],'p.png'),clip=make(['color=white:s=64x64:r=5','-f','lavfi','-i','sine=440','-t','1','-pix_fmt','yuv420p'],'c.mp4');
  const seen={acquired:0,described:[],native:[],analyzed:[]};
  const options={scratchRoot:join(root,'scratch'),thumbnailRoot:join(root,'thumbs'),
    fetcher:async()=>Response.json({status:'picker',picker:[{url:'x'},{url:'y'}]}),
    acquirePost:async({directory})=>{seen.acquired++;const items=[];for(const [i,[from,kind]] of [[picture,'image'],[clip,'video'],[picture,'image']].entries()){const path=join(directory,'own-'+(i+1)+'.source');await copyFile(from,path);items.push({path,position:i+1,kind});}return {items,reason:null,page:{caption:'Real caption'}};},
    readMetadata:async()=>assert.fail('The page was already read.'),
    nativeExtract:async({audioPath,frames})=>{seen.native.push([Boolean(audioPath),frames.length]);return {transcript:audioPath?'(upbeat music)':null,ocr:frames.map(()=>({text:'READ TEXT',timeSeconds:1})),warnings:[],timings:{}};},
    describeVideo:async input=>{seen.described.push(input);return NOTES;},
    analyze:async input=>{seen.analyzed.push(input);return {summary:'Sorted.',destinations:{coachlab:{suggested:true,reason:'A drill.'}},provenance:{provider:'deepseek'}};}};
  return {root,picture,clip,seen,options};
}
const job=(id='one')=>({id,url:'https://www.instagram.com/p/'+id+'/',title:'Instagram post',collections:[]});

test('a slideshow is analyzed: every item is seen, its caption is kept, and its files are cleaned up',async t=>{
  const x=await setup(t),out=await processVideo(job(),x.options);
  assert.equal(out.status,'needs_analysis');assert.equal(out.result.summary,'Sorted.');assert.equal(out.result.caption,'Real caption');
  // Where the post belongs used to be thrown away here, so nothing was ever suggested for CoachLab or Personafy.
  assert.equal(out.result.destinations.coachlab.suggested,true);
  // Mixed posts stay out of the photo-only suggestions.
  assert.equal(out.result.extraction.photoOnly,false);
  assert.equal(out.result.extraction.slides,3);assert.ok(out.result.thumbnail);
  assert.deepEqual(x.seen.described[0].frames.map(f=>f.label),['Item 1 of 3','Item 2 of 3 (video)','Item 3 of 3']);
  assert.equal(x.seen.analyzed[0].videoNotes.backup,true);assert.equal(out.result.transcript,null);
  assert.deepEqual(await readdir(join(x.root,'retained-media')),[]);
});

test('Gemini gets the pictures and videos of a slideshow in order',async t=>{
  const x=await setup(t);let items;
  await processVideo(job(),{...x.options,watchVideo:async input=>{items=input.items.map(i=>[i.kind,i.position]);return {notes:{...RAW,speech:'words'}};}});
  assert.deepEqual(items,[['image',1],['video',2],['image',3]]);assert.equal(x.seen.described.length,0);
});

test('a pictures-only post found by the backup download is analyzed, without opening the page twice',async t=>{
  const x=await setup(t);let page;
  const out=await processVideo(job(),{...x.options,fetcher:async()=>Response.json({status:'error',error:{code:'no'}}),
    acquireFallback:async({slides})=>{assert.equal(slides,true);throw Object.assign(Error('x'),{code:'SLIDESHOW',page:{caption:'c',itemList:{}}});},
    acquirePost:async input=>{page=input.page;const post=await x.options.acquirePost(input);return {...post,items:post.items.slice(0,1)};}});
  assert.equal(out.result.summary,'Sorted.');assert.ok(page.itemList);
  // This complete single photo can be suggested for review.
  assert.equal(out.result.extraction.photoOnly,true);
});

test('Gemini at its limit no longer stops the batch: the backup watches, and DeepSeek still gets a description',async t=>{
  const x=await setup(t);
  const out=await processVideo(job(),{...x.options,watchVideo:async()=>{throw Object.assign(Error('The free Gemini limit for today is used up.'),{code:'GEMINI_DAILY_LIMIT'});}});
  assert.equal(out.result.videoNotes.backup,true);assert.equal(x.seen.analyzed.length,1);assert.match(out.result.extraction.warnings.join(),/backup on this computer/);
  // It can still be done again with Gemini later.
  assert.equal(finishedWithoutGemini([{status:'needs_analysis',result:out.result}]).length,1);
});

test('when the backup cannot start, the post goes back in the queue with its files; a bad answer is a clear failure',async t=>{
  const x=await setup(t),store=new LibraryStore(':memory:');t.after(()=>store.close());
  store.import([1,2].map(i=>({shortcode:'post'+i,url:'https://www.instagram.com/p/post'+i+'/',title:'x',collections:[]})));
  let broken=true;const kept=id=>retainedInput(join(x.root,'retained-media'),id);
  const queue=new ResearchQueue(store,(j,signal,gate)=>processVideo(j,{...x.options,signal,...gate,describeVideo:async()=>{if(broken)throw new LocalVideoError('Personafy is using the graphics card.',{unavailable:true});return NOTES;}}),{concurrency:1,minIntervalMs:0,readyInput:kept});
  const done=async()=>{for(let i=0;i<600&&(queue.running||queue.active.size);i++)await new Promise(r=>setTimeout(r,10));};
  queue.start(2);await done();
  assert.ok(store.list().every(v=>v.status==='pending'));assert.match(queue.status().stopReason,/Personafy is using the graphics card/);
  const id=store.list().find(v=>kept(v.id)).id;broken=false;x.seen.acquired=0;
  queue.start(1,new Set([id]));await done();
  assert.equal(x.seen.acquired,0);assert.equal(store.get(id).result.summary,'Sorted.');assert.equal(kept(id),false);
  const bad=await processVideo(job('bad'),{...x.options,describeVideo:async()=>{throw new LocalVideoError('no');}});
  assert.equal(bad.status,'failed');assert.match(bad.result.analysisFailure,/both could not/);
});

test('a post over the daily download limit waits for tomorrow while the others carry on',async t=>{
  const store=new LibraryStore(':memory:');t.after(()=>store.close());
  store.import([1,2].map(i=>({shortcode:'post'+i,url:'https://www.instagram.com/p/post'+i+'/',title:'x',collections:[]})));
  let runs=0;const queue=new ResearchQueue(store,async j=>{runs++;if(j.id==='post1')throw Object.assign(Error('They can run tomorrow.'),{setAside:true});return {status:'needs_analysis',result:{summary:'ok'}};},{minIntervalMs:0});
  t.after(()=>queue.stop());queue.start(3);for(let i=0;i<300&&queue.running;i++)await new Promise(r=>setTimeout(r,10));
  assert.equal(runs,2);assert.equal(store.get('post1').status,'pending');assert.equal(store.get('post1').attempts,0);assert.equal(store.get('post2').status,'needs_analysis');
  assert.match(queue.status().stopReason,/tomorrow/);
});

test('the backup sends pictures only to this computer, keeps heard words and read text, and tries a bad answer once more',async t=>{
  const x=await setup(t),sent=[];let n=0;
  const small=join(x.root,'s.jpg');execFileSync('ffmpeg',['-nostdin','-v','error','-i',x.picture,'-vf','scale=64:64','-y',small],{windowsHide:true});
  const watch=createLocalVideoWatcher({fetcher:async(url,o)=>{sent.push([url,JSON.parse(o.body)]);return Response.json({choices:[{message:{content:n++?JSON.stringify(RAW):'not json'}}]});}});
  const out=await watch({job:job(),frames:[{path:small,timeSeconds:1}],transcript:'(upbeat music) Hello there',ocr:[{text:'CABLE TIPS'}]});
  assert.equal(sent.length,2);assert.ok(sent.every(([url])=>url.startsWith('http://127.0.0.1:1234/')));
  assert.equal(out.speech,'Hello there');assert.deepEqual(out.onScreenText,['CABLE TIPS','Extra']);assert.equal(out.backup,true);
  assert.throws(()=>createLocalVideoWatcher({baseUrl:'https://example.com'}));
  await assert.rejects(createLocalVideoWatcher({fetcher:async()=>{throw Error('refused');}})({frames:[{path:small,timeSeconds:1}]}),e=>e.unavailable===true);
  assert.equal(spokenWords('♪ la la ♪ (upbeat music) [Applause]'),'');
});

test('the better model is used when it fits, the smaller one when it does not, and the memory is given back',async()=>{
  const run=async(free,{listed=[],failing=''}={})=>{const calls=[];const local=createLocalModel({cli:async(...a)=>{calls.push(a.slice(0,2).join(' '));if(a[0]==='load'&&a[1]===failing)throw Error('no');},models:async()=>listed,gpu:async()=>free});return {calls,name:await local(async name=>name)};};
  assert.deepEqual((await run(5900)).calls,['load qwen3-vl-4b-instruct','unload research-video']);
  assert.equal((await run(4000)).name,'qwen3-vl-2b-instruct');assert.equal((await run(5900,{failing:'qwen3-vl-4b-instruct'})).name,'qwen3-vl-2b-instruct');
  await assert.rejects(run(1000),e=>e.unavailable&&/busy/.test(e.message));
  await assert.rejects(run(5900,{listed:[{id:'personafy-visual',state:'loaded'}]}),/Personafy/);
});

test('the backup runs only for posts approved for DeepSeek',async t=>{
  const store=new LibraryStore(':memory:');t.after(()=>store.close());
  store.import(['a1a','b2b'].map(id=>({shortcode:id,url:'https://www.instagram.com/p/'+id+'/',title:'x',collections:[]})));
  const batch=new BatchController({store,queue:{},local:true,backup:async()=>NOTES});
  batch.current={paid:[{id:'a1a'}],budget:{active:true,videos:[{id:'a1a'},{id:'b2b'}]}};
  assert.equal((await batch.describeVideo({job:{id:'a1a'}})).backup,true);assert.equal(await batch.describeVideo({job:{id:'b2b'}}),undefined);
});

// A video with complete notes goes straight to sorting. Missing text still needs OCR frames.
test('decode extra video pictures only for incomplete notes',async t=>{
  const {clip,options}=await setup(t);
  for(const text of [['read already'],[]]){
    const out=await processVideo(job(),{...options,fixturePath:clip,
      watchVideo:async()=>({notes:{...RAW,onScreenText:text,speech:'heard'}})});
    assert.equal(out.result.extraction.framesExtracted,text.length?0:1);
    assert.equal(out.result.summary,'Sorted.');
  }
});

// Simulate LM Studio and verify that one batch loads once and releases on completion or failure.
test('warm backup reuses only its own live model and releases on errors',async()=>{
  const calls=[];
  let loaded=false;
  const local=createLocalModel({keepWarm:true,gpu:async()=>6000,
    models:async()=>loaded?[{id:'research-video',state:'loaded'}]:[],
    cli:async action=>{loaded=action==='load';calls.push(action);}});
  await local(async()=>NOTES);
  await local(async()=>NOTES);
  assert.deepEqual(calls,['load']);
  await local.release();
  await local.release();
  assert.deepEqual(calls,['load','unload']);
  await assert.rejects(local(async()=>{throw Error('No answer');}),/No answer/);
  assert.deepEqual(calls,['load','unload','load','unload']);
});
