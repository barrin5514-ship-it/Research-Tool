import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile,readdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {DatabaseSync} from 'node:sqlite';
import {GoogleGenAI} from '@google/genai';
import {analyzeVideo,createVideoWatcher,geminiProblem,normalizeVideoNotes,GeminiLimitError,GEMINI_DEFAULT_MODEL,VIDEO_NOTES_SCHEMA} from '../src/gemini-video.mjs';
import {LibraryStore} from '../src/store.mjs';
import {ResearchQueue} from '../src/queue.mjs';
import {BatchController} from '../src/batches.mjs';
import {createDeepSeekResearch,buildSortingPayload,SORTING_BYTES} from '../src/deepseek.mjs';
import {SavedAnalysis} from '../src/saved-analysis.mjs';
import {videoStatus} from '../public/result-view.mjs';

const NOTES={summary:'A boxer shows a pivot step on a mat. There is no speech.',onScreen:['The boxer steps left','The boxer pivots'],onScreenText:['PIVOT DRILL'],speech:'',topic:'Boxing footwork',takeaways:['Pivot on the front foot'],tools:[],people:[],products:[],unclear:['The last text is cut off'],confidence:'high'};
async function folder(t){const dir=await mkdtemp(join(tmpdir(),'gemini-'));t.after(()=>rm(dir,{recursive:true,force:true}));return dir;}
async function clip(t,bytes='fake video bytes'){const file=join(await folder(t),'input.mp4');await writeFile(file,bytes);return file;}
function library(t,count=3){const db=new LibraryStore(':memory:');db.import(Array.from({length:count},(_,i)=>({shortcode:'sample'+(i+1),url:'https://www.instagram.com/p/sample'+(i+1)+'/',title:'Example '+(i+1),collections:['Tech']})));t.after(()=>db.close());return db;}
// A stand-in for Google's client that records every step.
function fakeClient({answers=[NOTES],states=['PROCESSING','ACTIVE'],deleteFails=false}={}){
  const calls=[];let n=0,s=0;
  return {calls,files:{
    upload:async()=>{calls.push('upload');return {name:'files/abc',uri:'https://files.example/abc',state:states[0]};},
    get:async()=>{calls.push('get');return {name:'files/abc',uri:'https://files.example/abc',state:states[Math.min(++s,states.length-1)]};},
    delete:async()=>{calls.push('delete');if(deleteFails)throw Error('no');}},
    interactions:{create:async(body,options)=>{calls.push('analyze');const a=answers[Math.min(n++,answers.length-1)];fakeClient.last={body,options};if(a instanceof Error)throw a;return {output_text:typeof a==='string'?a:JSON.stringify(a)};}}};
}
const apiError=(status,message)=>Object.assign(Error(message),{status});
const watcher=(t,store,client,extra={})=>createVideoWatcher({apiKey:'fixture',store,client,pollMs:1,wait:async ms=>{extra.waits?.push(ms);},log:line=>extra.lines?.push(line),...extra.options});

test('the official SDK sends the real file, waits, asks for JSON, then deletes the upload',async t=>{
  const seen=[];let polls=0,origin;
  const server=createServer(async(req,res)=>{
    const chunks=[];for await(const c of req)chunks.push(c);const body=Buffer.concat(chunks);
    const path=new URL(req.url,origin).pathname;seen.push({method:req.method,path,body,key:req.headers['x-goog-api-key'],url:req.url});
    const json=(value,headers={})=>{res.writeHead(200,{'content-type':'application/json',...headers});res.end(JSON.stringify(value));};
    const file={name:'files/abc',uri:origin+'/v1beta/files/abc',mimeType:'video/mp4'};
    if(path.startsWith('/upload/')&&req.headers['x-goog-upload-command']==='start')return json({},{'x-goog-upload-url':origin+'/put-here'});
    if(path==='/put-here')return json({file:{...file,state:'PROCESSING'}},{'x-goog-upload-status':'final'});
    if(req.method==='GET')return json({...file,state:++polls<2?'PROCESSING':'ACTIVE'});
    if(req.method==='DELETE')return json({});
    if(path.endsWith('/interactions'))return json({id:'x',status:'completed',model:'m',steps:[{type:'model_output',content:[{type:'text',text:JSON.stringify(NOTES)}]}]});
    res.writeHead(404);res.end();
  });
  await new Promise(done=>server.listen(0,'127.0.0.1',done));t.after(()=>server.close());origin=`http://127.0.0.1:${server.address().port}`;
  const client=new GoogleGenAI({apiKey:'fixture-key',httpOptions:{baseUrl:origin,retryOptions:{attempts:1}}});
  const notes=await analyzeVideo({client,model:GEMINI_DEFAULT_MODEL,file:await clip(t),pollMs:1});
  assert.deepEqual(notes,NOTES);
  assert.equal(seen.find(x=>x.path==='/put-here').body.toString(),'fake video bytes');
  assert.equal(polls,2);
  const request=JSON.parse(seen.find(x=>x.path.endsWith('/interactions')).body);
  assert.equal(request.model,'gemini-3.8-flash');assert.equal(request.store,false);
  assert.deepEqual(request.input[0],{type:'video',uri:origin+'/v1beta/files/abc',mime_type:'video/mp4'});
  assert.match(request.input[1].text,/no audio[\s\S]*on-screen text[\s\S]*instead of guessing/);
  assert.deepEqual(request.response_format,{type:'text',mime_type:'application/json',schema:VIDEO_NOTES_SCHEMA});
  assert.equal(seen.at(-1).method,'DELETE');
  // The key travels in a header only, and the upload does not carry the post code or file path.
  assert.ok(seen.every(x=>!x.url.includes('fixture-key')&&!x.body.includes('input.mp4')));
  // The installed SDK must send exactly the same file bytes and instructions in one request.
  seen.length=0;
  let timing;
  await analyzeVideo({client,model:GEMINI_DEFAULT_MODEL,file:await clip(t),inlineBytes:1024,onTiming:value=>timing=value});
  assert.equal(seen.length,1);
  const direct=JSON.parse(seen[0].body);
  assert.equal(Buffer.from(direct.input[0].data,'base64').toString(),'fake video bytes');
  assert.equal(direct.input[0].mime_type,'video/mp4');
  assert.deepEqual(direct.input[1],request.input[1]);
  assert.deepEqual(direct.response_format,request.response_format);
  assert.equal(timing.geminiAttempts,1);
  assert.equal(timing.geminiInline,1);
});

test('the uploaded copy is deleted after a failure too, and a failed delete is only a warning',async t=>{
  for(const setup of [{states:['PROCESSING','FAILED']},{answers:['not json']},{answers:[apiError(500,'x')]}]){
    const client=fakeClient(setup);await assert.rejects(analyzeVideo({client,model:'m',file:await clip(t),pollMs:1}));assert.equal(client.calls.at(-1),'delete');
  }
  const warnings=[];await analyzeVideo({client:fakeClient({deleteFails:true}),model:'m',file:await clip(t),pollMs:1,onWarning:x=>warnings.push(x)});
  assert.match(warnings[0],/48 hours/);
});

test('a video is analyzed once: by post, after a restart, and when the same file is saved twice',async t=>{
  const dir=await folder(t),db=join(dir,'library.sqlite'),file=await clip(t),client=fakeClient();
  let store=new LibraryStore(db);await watcher(t,store,client)({job:{id:'one'},inputPath:file});store.close();
  store=new LibraryStore(db);const watch=watcher(t,store,client,{options:{model:'another-model'}});
  const again=await watch({job:{id:'one'},inputPath:await clip(t,'a new download of it')}),copy=await watch({job:{id:'two'},inputPath:file});
  assert.equal(again.notes.summary,NOTES.summary);assert.equal(copy.notes.summary,NOTES.summary);assert.equal(again.notes.model,GEMINI_DEFAULT_MODEL);
  assert.equal(client.calls.filter(x=>x==='upload').length,1);store.close();
});

test('videos go one at a time',async t=>{
  let active=0,most=0;const client=fakeClient(),create=client.interactions.create;
  client.interactions.create=async(...a)=>{most=Math.max(most,++active);await new Promise(r=>setTimeout(r,15));active--;return create(...a);};
  const watch=watcher(t,library(t),client);
  await Promise.all(['a','b','c'].map(async id=>watch({job:{id},inputPath:await clip(t,id)})));
  assert.equal(most,1);assert.equal(client.calls.filter(x=>x==='analyze').length,3);
});

test('a short rate limit waits as long as Google asks, then succeeds',async t=>{
  const waits=[],client=fakeClient({answers:[apiError(429,'{"error":{"status":"RESOURCE_EXHAUSTED","details":[{"quotaId":"RequestsPerMinute"},{"retryDelay":"7s"}]}}'),apiError(503,'busy'),NOTES]});
  const out=await watcher(t,library(t),client,{waits})({job:{id:'sample1'},inputPath:await clip(t)});
  assert.equal(out.notes.topic,'Boxing footwork');assert.deepEqual(waits,[8000,30000]);
});

test('limits stop, other problems fall back, and no reason ever contains the key or Google\'s text',async t=>{
  const day=apiError(429,'quotaId GenerateRequestsPerDayPerProjectPerModel-FreeTier limit: 20 retryDelay":"30s"');
  await assert.rejects(watcher(t,library(t),fakeClient({answers:[day]}))({job:{id:'sample1'},inputPath:await clip(t)}),e=>e instanceof GeminiLimitError&&e.code==='GEMINI_DAILY_LIMIT');
  const waits=[];await assert.rejects(watcher(t,library(t),fakeClient({answers:[apiError(429,'per minute')]}),{waits})({job:{id:'sample1'},inputPath:await clip(t)}),e=>e.code==='GEMINI_STILL_BUSY');assert.equal(waits.length,3);
  for(const [error,code,tries] of [[apiError(400,'API key not valid secret-abc'),'GEMINI_KEY',1],[apiError(404,'secret-abc'),'GEMINI_MODEL',1],[apiError(429,'free_tier limit: 0, per day secret-abc'),'GEMINI_NOT_FREE',1],[apiError(400,'secret-abc'),'GEMINI_REFUSED',1],[Error('secret-abc fetch failed'),'GEMINI_UNAVAILABLE',4]]){
    const store=library(t),lines=[],client=fakeClient({answers:[error]});
    const out=await watcher(t,store,client,{lines})({job:{id:'sample1'},inputPath:await clip(t)});
    assert.equal(out.notes,undefined);assert.match(out.warning,/older method/);assert.equal(client.calls.filter(x=>x==='analyze').length,tries);
    const event=store.db.prepare("SELECT detail FROM events WHERE action='gemini_failed'").get();assert.ok(event.detail.startsWith(code));
    assert.ok(!JSON.stringify([out,lines,event]).includes('secret-abc'));
  }
  assert.equal(geminiProblem(apiError(429,'limit: 0.5')).code,'GEMINI_BUSY');
});

test('odd answers are cleaned or refused',()=>{
  assert.throws(()=>normalizeVideoNotes({summary:' '}),/could not be used/);assert.throws(()=>normalizeVideoNotes(null));
  const n=normalizeVideoNotes({summary:'ok',onScreen:'no',tools:[1,' Cobalt '],confidence:'certain'});
  assert.deepEqual([n.onScreen,n.tools,n.speech,n.confidence],[[],['Cobalt'],'','low']);
});

const answers=Object.fromEntries(['what','why','next'].map(k=>[k,{bullets:['Use good form.','Start slowly.'],explanation:'Example.'}]));
const reply=value=>Response.json({usage:{prompt_tokens:100,completion_tokens:20},choices:[{message:{content:JSON.stringify({summary:'A pivot drill',answers,recommendations:[],...value})}}]});
const PROJECTS=[{id:'p1',name:'Martial Arts and Fitness',description:'Boxing drills',enabled:true},{id:'p2',name:'Tech',description:'Tools',enabled:true}];
const sort=(value,extra={})=>createDeepSeekResearch({apiKey:'fixture',approved:true,getProjects:()=>PROJECTS,fetcher:async(_,o)=>{sort.sent=JSON.parse(o.body);return reply(value);}})({job:{id:'x',url:'https://www.instagram.com/p/x/',title:'Instagram video',collections:['bjj']},transcript:'',ocr:[],frames:[{path:'never-read.jpg'}],videoNotes:NOTES,...extra});

test('DeepSeek gets the description even when the post has no words, and picks one of the owner\'s categories',async()=>{
  const result=await sort({sorting:{category:'Martial Arts and Fitness',confidence:'high',reason:'It teaches a boxing pivot.'}});
  const user=JSON.parse(sort.sent.messages[1].content);
  assert.equal(user.videoNotes.summary,NOTES.summary);assert.deepEqual(user.videoNotes.onScreenText,['PIVOT DRILL']);assert.deepEqual(Object.keys(user.projectContext),PROJECTS.map(p=>p.name));
  assert.ok(!JSON.stringify(sort.sent).includes('image_url'));
  assert.equal(result.sorting.category,'Martial Arts and Fitness');assert.equal(result.needsReview,undefined);
  assert.equal(result.recommendations[0].projectId,'p1');assert.deepEqual(result.visualFindings,NOTES.onScreen);
});

test('unsure, unknown, missing and made-up categories become Needs Review and are filed nowhere',async()=>{
  for(const sorting of [{category:'Tech',confidence:'low',reason:'Not clear.'},{category:'Needs Review',confidence:'high'},{category:'Gardening',confidence:'high'},{category:'constructor',confidence:'high'},undefined]){
    const result=await sort({sorting,recommendations:[{project:'Tech',application:'Maybe useful'}]});
    assert.ok(result.needsReview.reason);assert.deepEqual(result.recommendations,[]);assert.equal(result.sorting,undefined);
    assert.equal(videoStatus({status:'needs_analysis',result}),'Needs Review');
  }
  const mixed=await sort({sorting:{category:'Tech',confidence:'medium',reason:'A tool.'},recommendations:[{project:'Gardening',application:'Plant it'},{project:'Tech',application:'Try it'}]});
  assert.deepEqual(mixed.recommendations.map(r=>[r.project,r.application]),[['Tech','Try it']]);
});

test('a very long post is shortened to stay inside the approved price',()=>{
  const long={...NOTES,summary:'é'.repeat(3000),speech:'語'.repeat(12000),onScreen:Array(30).fill('x'.repeat(500)),onScreenText:Array(60).fill('"'.repeat(400))};
  const payload=buildSortingPayload({job:{url:'u',title:'語'.repeat(12000),collections:['food']},transcript:'t'.repeat(12000),ocr:[],projectContext:Object.fromEntries(Array.from({length:6},(_,i)=>['Project '+i,'d'.repeat(400)])),videoNotes:long});
  assert.ok(Buffer.byteLength(JSON.stringify(payload))<=SORTING_BYTES);assert.ok(JSON.parse(payload.messages[1].content).videoNotes.speech);
});

async function batchOf(t,store,gemini,fetcher){
  const dataRoot=await folder(t);let batch;const seen=[];
  // The same order as the real processor: Gemini first, then DeepSeek.
  const queue=new ResearchQueue(store,async(job,signal)=>{
    seen.push(job.id);let watched;
    try{watched=await batch.watchVideo({job,inputPath:'unused',signal});}catch(error){throw Object.assign(error,{stopBatch:error instanceof GeminiLimitError});}
    const result=await batch.localAnalysis({job,signal,frames:[],transcript:'',ocr:[],...(watched?.notes?{videoNotes:watched.notes}:{})},async()=>({summary:'local',provenance:{provider:'local'}}),'local');
    return {status:'needs_analysis',result:{...result,...(watched?.notes?{videoNotes:watched.notes}:{})}};
  },{readyInput:()=>true,concurrency:2});
  batch=new BatchController({queue,store,dataRoot,local:true,apiKey:'fixture',gemini,fetcher});
  return {batch,queue,seen,run:async options=>{const preview=batch.prepareBatch(options);await batch.start({...options,token:preview.token,confirmed:true});for(let i=0;i<500&&(queue.running||queue.active.size);i++){queue.tick();await new Promise(r=>setTimeout(r,3));}await batch.pendingWrite;return preview;}};
}

test('Gemini watches only the posts approved for DeepSeek, and the preview says what is sent where',async t=>{
  const store=library(t),watched=[];
  const x=await batchOf(t,store,async({job})=>{watched.push(job.id);return {notes:NOTES};},async(_,o)=>{const u=JSON.parse(JSON.parse(o.body).messages[1].content);assert.ok(u.projectContext.Tech);assert.deepEqual(u.collections,['Tech']);return reply({sorting:{category:'Tech',confidence:'high',reason:'A tool.'}});});
  const preview=await x.run({size:3,split:true});
  assert.deepEqual(watched,['sample2']);assert.match(preview.note,/Google receives the video file/);
  assert.equal(store.get('sample2').result.sorting.category,'Tech');assert.equal(store.get('sample1').result.summary,'local');
});

test('the daily limit stops the batch cleanly, spends nothing on that post, and the next run carries on',async t=>{
  const store=library(t),asked=[];let full=true;
  const x=await batchOf(t,store,async({job})=>{asked.push(job.id);if(full&&asked.length>1)throw new GeminiLimitError('GEMINI_DAILY_LIMIT','The free Gemini limit for today is used up.');return {notes:NOTES};},async()=>reply({sorting:{category:'Tech',confidence:'high',reason:'A tool.'}}));
  x.queue.concurrency=1;await x.run({size:3,split:'all'});
  assert.deepEqual(store.list().map(v=>[v.id,v.status]).sort(),[['sample1','needs_analysis'],['sample2','pending'],['sample3','pending']]);
  assert.match(x.queue.status().stopReason,/limit for today/);assert.equal(store.get('sample2').attempts,0);
  full=false;await x.run({size:3,split:'all'});
  assert.ok(store.list().every(v=>v.status==='needs_analysis'));assert.equal(asked.filter(id=>id==='sample1').length,1);
});

test('finished posts are re-sorted only when chosen, keep their old result until then, and are not picked twice',async t=>{
  const store=library(t),old={summary:'Old result',recommendations:[],provenance:{provider:'deepseek'}};
  for(const id of ['sample1','sample2'])store.finish(id,{status:'needs_analysis',result:{...old}});
  const x=await batchOf(t,store,async()=>({notes:NOTES}),async()=>reply({sorting:{category:'Tech',confidence:'high',reason:'A tool.'}}));
  assert.throws(()=>x.batch.prepareBatch({size:3,resort:true}),/DeepSeek for every post/);
  const preview=x.batch.prepareBatch({size:3,resort:true,split:'all'});assert.equal(preview.count,2);assert.equal(store.get('sample1').status,'needs_analysis');
  await assert.rejects(x.batch.start({size:3,split:'all',token:preview.token,confirmed:true}),/approval/);
  await x.run({size:3,resort:true,split:'all'});
  assert.equal(store.get('sample1').result.sorting.category,'Tech');assert.equal(store.get('sample3').status,'pending');
  assert.throws(()=>x.batch.prepareBatch({size:3,resort:true,split:'all'}),/No finished posts/);
  store.requeueFinished(['sample1']);assert.equal(store.get('sample1').result.sorting.category,'Tech');
  store.finish('sample1',{status:'failed',result:{analysisFailure:'No answer.'}});assert.equal(store.get('sample1').result.summary,'A pivot drill');assert.equal(store.get('sample1').result.analysisFailure,'No answer.');
});

test('the processor hands Gemini the real file, keeps going without it, and keeps the video when a limit stops the batch',async t=>{
  const {processVideo}=await import('../src/processor.mjs'),{promisify}=await import('node:util'),{execFile}=await import('node:child_process');
  const {mkdir,stat,copyFile}=await import('node:fs/promises');
  const root=await mkdtemp(join(process.cwd(),'.processor-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const clipFile=join(root,'silent.mp4');await promisify(execFile)('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=blue:s=64x64:r=5','-t','1','-c:v','libx264','-pix_fmt','yuv420p','-y',clipFile]);
  const kept=join(root,'retained-media','silent');
  const run=async watchVideo=>{await mkdir(kept,{recursive:true});await copyFile(clipFile,join(kept,'input.mp4'));return processVideo({id:'silent',url:'https://www.instagram.com/p/silent/',title:'x',collections:[]},{scratchRoot:join(root,'scratch'),watchVideo,
    analyze:async input=>({summary:input.videoNotes?.summary||'older method',recommendations:[],needsReview:{reason:'Unsure'},provenance:{provider:'deepseek'}})});};
  let size=0;const good=await run(async({inputPath})=>{size=(await stat(inputPath)).size;return {notes:NOTES};});
  assert.ok(size>0);assert.equal(good.result.extraction.hasAudio,false);assert.equal(good.result.summary,NOTES.summary);assert.equal(good.result.videoNotes.topic,NOTES.topic);assert.equal(good.result.needsReview.reason,'Unsure');assert.equal(good.result.extraction.visionStatus,'analyzed');
  const fallback=await run(async()=>({warning:'Gemini could not watch this video, so the older method was used.'}));
  assert.equal(fallback.result.summary,'older method');assert.ok(fallback.result.extraction.warnings.some(x=>/older method/.test(x)));
  await assert.rejects(run(async()=>{throw new GeminiLimitError('GEMINI_DAILY_LIMIT','The free Gemini limit for today is used up.');}),e=>e.stopBatch===true&&/carry on/.test(e.message));
  assert.ok((await stat(join(kept,'input.mp4'))).size>0);
});

test('the owner\'s project choice settles Needs Review, and Run again uses the saved description',async t=>{
  const store=library(t,1);store.finish('sample1',{status:'needs_analysis',result:{summary:'s',recommendations:[],needsReview:{reason:'Unsure',suggested:[]},videoNotes:NOTES,provenance:{provider:'deepseek'}}});
  let sent;const saved=new SavedAnalysis({store,apiKey:'fixture',fetcher:async(_,o)=>{sent=JSON.parse(o.body);return reply({sorting:{category:'Tech',confidence:'high',reason:'A tool.'}});}});
  const tech=store.projects().find(p=>p.name==='Pennywise');
  store.moveToProject('sample1',tech.id);assert.equal(store.get('sample1').result.needsReview,undefined);assert.equal(store.get('sample1').result.recommendations[0].projectId,tech.id);
  store.db.exec('DELETE FROM manual_projects');
  // No apply plan is made here, so only the one sorting call is sent.
  store.projects().forEach(p=>store.saveApplyPlan({projectId:p.id,videoId:'sample1',plan:{}}));
  const {token}=saved.prepare('sample1');await saved.confirm({token,confirmed:true});
  assert.equal(JSON.parse(sent.messages[1].content).videoNotes.summary,NOTES.summary);
  const after=store.get('sample1').result;assert.equal(after.needsReview,undefined);assert.equal(after.sorting.category,'Tech');assert.equal(after.videoNotes.summary,NOTES.summary);
});

test('an existing library is backed up once before the new table is added, and its posts are unchanged',async t=>{
  const dir=await folder(t),file=join(dir,'library.sqlite');
  let store=new LibraryStore(file);store.import([{shortcode:'old',url:'https://www.instagram.com/p/old/',title:'Old'}]);store.db.exec('DROP TABLE video_notes');const before=store.get('old');store.close();
  store=new LibraryStore(file);assert.deepEqual(store.get('old'),before);store.close();new LibraryStore(file).close();
  const copies=await readdir(join(dir,'backups'));assert.equal(copies.length,1);
  const copy=new DatabaseSync(join(dir,'backups',copies[0]),{readOnly:true});assert.equal(copy.prepare('SELECT count(*) n FROM videos').get().n,1);copy.close();
});

test('the key has a place in .env, .env is ignored by Git, and the server reads it privately',async()=>{
  const read=name=>readFile(new URL('../'+name,import.meta.url),'utf8');
  assert.match(await read('.gitignore'),/^\.env$/m);assert.match(await read('.env.example'),/^GEMINI_API_KEY=\r?$/m);assert.match(await read('.env.example'),/^GEMINI_MODEL=gemini-3\.8-flash\r?$/m);
  assert.doesNotMatch(await read('src/server.mjs'),/process\.env\.GEMINI_API_KEY\s*=/);
});

// A broken response must not skip a healthy model or cause a second upload.
test('invalid Gemini notes fall through on the same upload',async t=>{
  const client=fakeClient({answers:['bad json',{},NOTES]});
  const notes=await analyzeVideo({client,file:await clip(t),model:'first',moreModels:['second','third'],pollMs:1});
  assert.equal(notes.summary,NOTES.summary);
  assert.deepEqual(client.calls,['upload','get','analyze','analyze','analyze','delete']);
});

// A slower first slide must not move to the end. Even a late upload needs deletion.
test('carousel transfers are bounded, ordered and cleaned on partial failure',async()=>{
  for(const fail of [false,true]){
    const client=fakeClient(),deleted=[];
    let active=0,peak=0;
    client.files.upload=async({file})=>{
      peak=Math.max(peak,++active);
      await new Promise(resolve=>setTimeout(resolve,file==='1'?20:1));
      active--;
      if(fail&&file==='2')throw Error('upload failed');
      return {state:'ACTIVE',uri:file,name:file};
    };
    client.files.delete=async({name})=>deleted.push(name);
    const run=analyzeVideo({client,model:'test',items:['1','2','3','4'].map(path=>({path,kind:'image'}))});
    if(fail){
      await assert.rejects(run,/upload failed/);
      assert.deepEqual(deleted.sort(),['1','3']);
      assert.deepEqual(client.calls,[]);
    }else{
      await run;
      assert.deepEqual(fakeClient.last.body.input.slice(0,-1).map(item=>item.uri),['1','2','3','4']);
      assert.deepEqual(deleted.sort(),['1','2','3','4']);
    }
    assert.equal(peak,3);
  }
});

// Size limits apply to the whole post, and only a confirmed body rejection retries the transfer.
test('direct media respects the combined size and falls back only for oversized requests',async t=>{
  const items=[{path:await clip(t,'one'),kind:'image'},{path:await clip(t,'two'),kind:'image'}];
  const client=fakeClient({states:['ACTIVE']});
  await analyzeVideo({client,model:'m',items,inlineBytes:5});
  assert.deepEqual(client.calls,['upload','upload','analyze','delete','delete']);
  const rejected=fakeClient({states:['ACTIVE'],answers:[apiError(413,'too large'),NOTES]});
  await analyzeVideo({client:rejected,model:'m',items,inlineBytes:6});
  assert.deepEqual(rejected.calls,['analyze','upload','upload','analyze','delete','delete']);
  const refused=fakeClient({answers:[apiError(403,'refused')]});
  await assert.rejects(analyzeVideo({client:refused,model:'m',items,inlineBytes:6}));
  assert.deepEqual(refused.calls,['analyze']);
});
