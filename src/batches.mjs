import {nextBatch,finishedWithoutGemini} from '../public/batch-preview.mjs';
import {randomUUID,createHash} from 'node:crypto';
import {mkdir,readFile,writeFile,readdir,stat} from 'node:fs/promises';
import {basename,join} from 'node:path';
import {isTestFixture,hasDeepSeekResult,failedReason} from '../public/result-view.mjs';
import {budgetedFetch,writeBudget} from './deepseek-budget.mjs';
import {INPUT_LIMITS} from '../public/input-limits.mjs';
import {createDeepSeekResearch,estimateResearchRequest} from './deepseek.mjs';
import {callLimit,planFor,validatePlan,splitAnalyzer} from './split-analysis.mjs';
import {analysisFingerprint,reusableResult} from './ready-analysis.mjs';
const GEMINI_NOTE=' Gemini looks at each post first (free tier): Google receives the video file, or the pictures of a slideshow, and DeepSeek also gets its description.';
export class BatchController{
 // Use the same frozen selection for the preview and the confirmed run.
 selection(options){
   const {failedOnly=false,collection='All',size=10,id,resort=false}=options;
   let list=this.store.list();
   // Owner's choice only: finished posts that Gemini has not watched yet.
   if(resort){
     if(failedOnly||options.split!=='all'||!this.gemini)throw Error('To re-sort finished posts, choose DeepSeek for every post, and add GEMINI_API_KEY first.');
     list=finishedWithoutGemini(list).map(v=>({...v,status:'pending',available_at:0}));
   }
   if(failedOnly)list=list.filter(v=>v.status==='failed').map(v=>({...v,status:'pending',available_at:0}));
   return nextBatch(list,{size,collection,id,excluded:this.store.excludedCollections()});
 }
 async localAnalysis(input,analyze,model){
   const batch=this.current;
   const paid=batch.paid.some(v=>v.id===input.job.id);
   // With Gemini's description DeepSeek also sees the projects, so a changed project means a new answer.
   const projects=paid&&input.videoNotes?JSON.stringify(this.store.activeProjects().map(p=>[p.name,p.description])):'';
   const key=await analysisFingerprint(input,paid?'deepseek-flash-text-v1'+projects:model);
   input.signal?.throwIfAborted();
   const answer=!batch.force&&reusableResult(input.job.result,key);
   if(answer)return answer;
   const result=await (paid?batch.external(input):analyze(input));
   return {...result,analysisKey:key};
 }

 // Gemini watches only posts that go to DeepSeek in this confirmed batch, after a preview that said so. Free local posts are unchanged.
 async watchVideo(input){
   const batch=this.current,id=input.job.id;
   if(!this.gemini||!batch?.watch||!batch.budget.active||batch.stopped||this.store.isExcluded(this.store.get(id)))return;
   if(!(this.local?batch.paid:batch.budget.videos).some(v=>v.id===id))return;
   return this.gemini(input);
 }

 // The backup for Gemini runs on this computer, for the same posts: those the owner approved for DeepSeek.
 async describeVideo(input){
   const batch=this.current,id=input.job.id;
   if(!this.backup||!batch?.budget.active||batch.stopped||this.store.isExcluded(this.store.get(id)))return;
   if(!(this.local?batch.paid:batch.budget.videos).some(v=>v.id===id))return;
   return this.backup(input);
 }

 // Local analysis uses the same queue without authorizing any paid requests.
 constructor({store,queue,dataRoot,apiKey,gemini=null,backup=null,local=false,onUsage=async()=>{},fetcher=fetch}){Object.assign(this,{store,queue,dataRoot,apiKey,gemini,backup,local,onUsage,fetcher});this.current=null;this.pendingWrite=Promise.resolve();queue.onIdle=()=>this.end();}
 // Download only the waiting selection. This cannot create a budget or allow model calls.
 prepareMedia({size=10,collection='All'}={}){
   if(this.starting||this.queue.running||this.queue.active.size||this.current?.budget.active)throw Error('Wait for the current batch to finish.');
   if(![3,5,10,25].includes(size))throw Error('Choose 3, 5, 10 or 25 posts.');
   const ids=new Set(this.selection({size,collection}).map(v=>v.id));
   if(!ids.size)throw Error('No waiting posts to prepare.');
   this.preview=null;
   return this.queue.start(size,ids,{prepareOnly:true});
 }
 // shownUpload: the owner already confirmed one post after a preview that named Google.
 async start(options={},shownUpload=false){
  const {size=10,collection='All',id}=options;
  if(this.starting||this.queue.running||this.queue.active.size)throw Error('Wait for the current batch to finish.');
  if(![3,5,10,25].includes(size)&&!(size===1&&typeof id==='string'))throw Error('Choose 3, 5, 10 or 25 videos.');
  if(!this.local&&!this.apiKey?.trim())throw Error('Configure the server-side DeepSeek key first.');
  const selected=this.selection(options);
  const plan=planFor(selected,options);
  const guarded=options.split||options.failedOnly||options.force||options.token||options.resort;
  if(guarded){
    // Without local mode, the only thing to approve here is sending the videos to Google.
    if(!this.local&&(!this.gemini||options.split||options.failedOnly||options.force||options.resort))throw Error('Local options are unavailable.');
    validatePlan(this.preview,plan,options);
    this.preview=null;
  }
  const videos=selected.map(({id,url,title,collections})=>({id,url,title,collections}));
  if(!videos.length)throw Error(options.failedOnly?'No failed posts in this selection.':options.resort?'No finished posts are left to re-sort in this selection.':'No waiting videos are available in this collection.');
  this.starting=true;this.cancelStart=false;
  try{
    await this.pendingWrite;
    await mkdir(this.dataRoot,{recursive:true});
    const file=join(this.dataRoot,'batch-'+randomUUID()+'.json');
    const limit=plan.paid.length*callLimit;
    const budget={active:true,local:this.local,mode:limit?'bounded':'tracking',
      maxCalls:this.local?plan.paid.length:videos.length*2,
      limitUSD:limit,perCallLimitUSD:callLimit,videos,requests:[]};
    await writeFile(file,JSON.stringify(budget,null,2),{flag:'wx'});
    this.store.startStepTimes?.(basename(file));
    this.current={file,budget,collection,paid:plan.paid,force:options.force===true,watch:this.local||Boolean(options.token)||shownUpload};
    if(this.cancelStart){this.end();await this.pendingWrite;return this.queue.status();}
    if(guarded&&planFor(this.selection(options),options).fingerprint!==plan.fingerprint)
      throw Error('The library changed. Preview again.');
    if(limit)this.current.external=splitAnalyzer(this.current,this);
    // Only failed rows in the approved selection can be requeued.
    if(options.failedOnly)this.store.transaction(()=>{
      for(const {id} of videos){
        if(this.store.get(id)?.status!=='failed')throw Error('The failed list changed.');
        this.store.retry(id);
      }
    });
    // Finished posts keep their old result until the new one is ready.
    if(options.resort)this.store.requeueFinished(videos.map(v=>v.id));
    return this.queue.start(size,new Set(videos.map(v=>v.id)));
  }catch(error){this.end();throw error;}
  finally{this.starting=false;}
 }
 singleSnapshot(id){const video=this.store.get(id);if(!video||!['pending','retry_wait'].includes(video.status)||(video.available_at||0)>Date.now())throw Error('Choose a waiting post that is ready to run.');if(isTestFixture(video)||this.store.isExcluded(video))throw Error('This post is excluded from processing.');const projects=this.store.activeProjects();return {video,projects,fingerprint:createHash('sha256').update(JSON.stringify({id:video.id,url:video.url,title:video.title,status:video.status,collections:video.collections,projects})).digest('hex')};}
 prepareSingle(id){if(this.starting||this.queue.running||this.queue.active.size)throw Error('Wait for the current batch to finish before running one post.');const snapshot=this.singleSnapshot(id),projectContext=Object.fromEntries(snapshot.projects.map(p=>[p.name,p.description]));const estimatedUSD=estimateResearchRequest({job:snapshot.video,transcript:'x'.repeat(INPUT_LIMITS.transcriptCharacters),ocr:Array.from({length:INPUT_LIMITS.ocrSnippets},()=>({text:'x'.repeat(INPUT_LIMITS.ocrSnippetCharacters)})),projectContext});this.singlePreview={id,token:randomUUID(),at:Date.now(),fingerprint:snapshot.fingerprint};/* The local AI is free, so no DeepSeek price is shown for it. */if(this.local)return {id,token:this.singlePreview.token,title:snapshot.video.title,estimatedUSD:0,note:'Uses the local model on this computer. No paid API calls.'};return {id,token:this.singlePreview.token,title:snapshot.video.title,estimatedUSD,note:'Estimate assumes a full transcript and on-screen text. Actual cost depends on the extracted text; skipped content costs nothing.'+(this.gemini?GEMINI_NOTE:'')};}
 prepareBatch(options={}){const {size=10,collection='All'}=options;if(this.starting||this.queue.running||this.queue.active.size)throw Error('Wait for the current batch to finish.');if(![3,5,10,25].includes(size))throw Error('Choose 3, 5, 10 or 25 videos.');const videos=this.selection(options);if(!videos.length)throw Error(options.failedOnly?'No failed posts in this selection.':options.resort?'No finished posts are left to re-sort in this selection.':'No waiting videos are available in this collection.');
  // The local model has no token charge and never generates paid apply plans.
  if(this.local){
    if(options.split&&!this.apiKey?.trim())throw Error('DeepSeek split is unavailable. Select local analysis.');
    const plan=planFor(videos,options);
    if(options.split&&!plan.paid.length)throw Error('Choose at least two posts for split analysis.');
    // Keep only the current approval, without retaining old analysis records.
    this.preview={token:plan.token,fingerprint:plan.fingerprint,expires:plan.expires};
    const titles=plan.paid.map(v=>v.title||v.id);
    return {count:videos.length,token:plan.token,estimatedUSD:plan.paid.length*callLimit,paidTitles:titles,
      note:titles.length?'DeepSeek receives the source URL, caption, transcript, on-screen text and research override for the listed posts. No media or project history. One call per listed post, up to $0.01 each.'+(this.gemini?' Gemini looks at each listed post first (free tier): Google receives the video file, or the pictures of a slideshow, and DeepSeek also gets its description, the post collections and your project names and descriptions.':''):'Uses the local model on this computer. No paid API calls.'};
  }
  if(options.failedOnly||options.split||options.force||options.resort)throw Error('These controls require local mode.');
  const projects=this.store.activeProjects(),projectContext=Object.fromEntries(projects.map(p=>[p.name,p.description]));const perVideo=estimateResearchRequest({job:videos[0],transcript:'x'.repeat(INPUT_LIMITS.transcriptCharacters),ocr:Array.from({length:INPUT_LIMITS.ocrSnippets},()=>({text:'x'.repeat(INPUT_LIMITS.ocrSnippetCharacters)})),projectContext});const estimatedUSD=perVideo*videos.length;
  // With Gemini on, the approval carries a token: no token, no upload.
  const upload=this.gemini?planFor(videos,options):null;if(upload)this.preview={token:upload.token,fingerprint:upload.fingerprint,expires:upload.expires};
  return {count:videos.length,...(upload?{token:upload.token}:{}),estimatedUSD,note:'Upper estimate, one summary per post. Apply plans are not included: each one is made only when you press Apply this, with its own price. Actual cost depends on extracted text.'+(upload?GEMINI_NOTE:'')};}
 async confirmSingle({token,confirmed}){const preview=this.singlePreview;if(confirmed!==true||!preview||preview.token!==token||Date.now()-preview.at>600000)throw Error('Review the estimated cost and confirm this post first.');if(this.starting||this.queue.running||this.queue.active.size)throw Error('Wait for the current batch to finish before running one post.');if(this.singleSnapshot(preview.id).fingerprint!==preview.fingerprint)throw Error('The post or projects changed. Review the estimated cost again.');this.singlePreview=null;return this.start({size:1,id:preview.id},Boolean(this.gemini));}
 end(){const batch=this.current;if(!batch||!batch.budget.active)return;batch.budget.active=false;/* Re-sort posts that never got their turn become finished posts again. */this.store.restoreUnfinished?.();this.pendingWrite=this.pendingWrite.then(async()=>{
    // Finish releasing the GPU before the next batch can begin.
    await this.backup?.release?.();
    const b=JSON.parse(await readFile(batch.file,'utf8'));b.active=false;await writeBudget(batch.file,b);});this.pendingWrite.catch(()=>{});}
 stop(){this.cancelStart=true;if(this.current)this.current.stopped=true;this.queue.pause('Stopped by owner; active posts finish.');return this.queue.status();}
 async status(){await this.pendingWrite;let file=this.current?.file;if(!file){try{const files=await readdir(this.dataRoot);const choices=await Promise.all(files.filter(n=>/^batch-[a-f0-9-]+\.json$/.test(n)).map(async name=>({file:join(this.dataRoot,name),at:(await stat(join(this.dataRoot,name))).mtimeMs})));file=choices.sort((a,b)=>b.at-a.at)[0]?.file;}catch{}}if(!file)return {active:false,costUSD:0,unknownUsage:false,posts:[],done:0,total:0};const b=JSON.parse(await readFile(file,'utf8'));const times=this.store.stepTimes?.(basename(file))||{};const posts=b.videos.map(p=>{const video=this.store.get(p.id),request=b.requests.find(r=>r.id===p.id);let label=video?.status==='running'?'Working on it':video?.status==='failed'?'Failed':['pending','retry_wait'].includes(video?.status)?'Up next':hasDeepSeekResult(video)||['completed','skipped'].includes(video?.status)?'Done':video?.status==='needs_analysis'?(b.local&&video.result?.summary?'Local summary':'Failed'):'Up next';return {id:p.id,title:video?.result?.title||p.title,collections:video?.collections||p.collections||[],label,reason:label==='Failed'&&video?failedReason(video):null,timings:times[p.id]||null};});return {active:Boolean(this.current?.budget.active),costUSD:b.requests.reduce((n,r)=>n+(r.usage?.estimatedUSD||0)+(r.applyUSD||0),0),unknownUsage:b.requests.some(r=>!r.usage),collection:this.current?.collection||'Selected collection',posts,done:posts.filter(p=>['Done','Failed','Local summary'].includes(p.label)).length,total:posts.length};}
 async analyze(evidence){if(this.local)throw Error('Paid analysis is unavailable in local mode.');if(this.store.isExcluded(this.store.get(evidence.job.id)))return {summary:'Skipped: excluded collection',skipReason:'excluded_collection',recommendations:[]};const batch=this.current;if(!batch?.budget.active||!batch.budget.videos.some(v=>v.id===evidence.job.id))throw Error('This video is outside the active batch.');const analyze=createDeepSeekResearch({apiKey:this.apiKey,approved:true,retryOnInvalid:true,getProjects:()=>this.store.activeProjects(),getDestinationExamples:()=>this.store.destinationExamples(8),fetcher:budgetedFetch(batch.file,this.fetcher),onUsage:async record=>{await this.onUsage(record);const b=JSON.parse(await readFile(batch.file,'utf8'));const request=b.requests.find(r=>r.id===record.videoId);if(record.usage&&request)request.usage=record.usage;await writeBudget(batch.file,b);}});try{return await analyze(evidence);}catch(error){this.queue.pause('DeepSeek failed; batch stopped without a paid retry.');throw error;}}
}
