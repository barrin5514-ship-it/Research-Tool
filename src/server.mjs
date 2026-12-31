import {releaseCopies} from './personafy-cleanup.mjs';
import {retainedInput} from './ready-analysis.mjs';
import {ReferenceHandoff} from './reference-handoff.mjs';
import {SavedSync} from './saved-sync.mjs';
import {Wishlist} from './wishlist.mjs';
import {SavedAnalysis} from './saved-analysis.mjs';
import {INPUT_LIMITS} from '../public/input-limits.mjs';
import {thumbnailVideos,readThumbnail} from './thumbnails.mjs';
import {ProjectCombinations} from './project-combinations.mjs';
import {ProjectApplyPlans} from './project-apply.mjs';
import {researchCounts,visualReference} from '../public/result-view.mjs';
import {ProjectRechecks} from './project-rechecks.mjs';
import {createBalanceTracker} from './deepseek-balance.mjs';
import {BatchController} from './batches.mjs';
import { createServer } from 'node:http';
import { readFile, mkdir, open, unlink } from 'node:fs/promises';
import { join, resolve, dirname } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { LibraryStore } from './store.mjs';
import { ResearchQueue } from './queue.mjs';
import { parseExport, normalizePastedPostUrl } from './importer.mjs';
import { processVideo,cleanupStaleAttempts } from './processor.mjs';
import { createLocalResearch } from './research.mjs';
import { createAnalyzer } from './analyzer-integration.mjs';
import { createWindowsExtraction } from './windows-extraction.mjs';
import {createEvidenceResearch} from './evidence-research.mjs';
import {recordUsage,readUsage,usageSummary} from './deepseek-usage.mjs';
import {createBrowserFallback} from './browser-fallback.mjs';
import {ClaimCheck} from './claim-check.mjs';
import {fetchShoppingImage,braveKey} from './brave.mjs';
import {BraveQuota,unlimitedQuota} from './brave-quota.mjs';
import {CoachlabSender} from './coachlab-auto.mjs';
import {isFightPost} from '../public/destinations.mjs';
import {DRAFT_PROFILES} from './project-drafts.mjs';
import {verifyPosts} from './post-checks.mjs';
import {enrichPosts} from './post-enrichment.mjs';
import {createStaticResolver} from './static-files.mjs';
import {createVideoWatcher,geminiModels} from './gemini-video.mjs';
import {createBackupWatcher} from './local-model.mjs';
import {acquireReference} from './reference-acquisition.mjs';
import {createInstagramPace,INSTAGRAM_GAP_MS} from './instagram-pace.mjs';

const ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const USAGE_FILE=process.env.RESEARCH_USAGE_FILE||join(ROOT,'.research-data','deepseek-usage.jsonl');
const staticFiles=createStaticResolver({root:join(ROOT,'public')});
const MAX_BODY = INPUT_LIMITS.importRequestBytes;
async function readJson(req) {
  const chunks = []; let length = 0;
  for await (const chunk of req) { length += chunk.length; if (length > MAX_BODY) { const error = new Error('These files are too large to upload together. Choose fewer files under 25 MB each.'); error.status = 413; throw error; } chunks.push(chunk); }
  try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch { throw new Error('Invalid JSON request'); }
}
export function createApp({store,queue,cleanupEnabled=false,localAIEnabled=false,researchProvider='deepseek',paidApproval=false,port=5199,thumbnailRoot=join(ROOT,'.research-data','thumbnails'),onShutdown,browserSession,batches,balanceTracker,rechecks,combinations,braveKey:key='',braveQuota=unlimitedQuota,handoffOptions={},deepseekKey=process.env.DEEPSEEK_API_KEY,deepseekFetch=fetch,coachlabSettings={}}) {
  // Paid actions work whenever this session has a DeepSeek key, including when batches use the local AI (25 Dec 2026).
  // Without one they say so straight away, instead of showing a price and then failing. Every action still asks before it spends.
  const deepseekReady=researchProvider==='deepseek'||Boolean(deepseekKey?.trim());
  const needDeepSeek=()=>{if(!deepseekReady)throw Error('DeepSeek is off because the tool was started without it. Close the tool and start it with Research Online to use it.');};
  // A stopped check finishes its current page before yielding the browser.
  let stopChecks=false;
  const enrichment={running:false,done:0,total:0,message:'',stopped:null};
  // Keep the interrupted selection local. Send only counts to the dashboard.
  const pausedChecks=store.setting('paused-verification',null);
  if(pausedChecks)Object.assign(enrichment,{verifying:true,stopped:pausedChecks.message,
    message:pausedChecks.message,done:pausedChecks.done,total:pausedChecks.total,resume:pausedChecks.ids.length});
  function saveProgress(result,offset=0){
    const {pending=[],message,stopped,done,total}=result;
    const pause=stopped&&pending.length?{ids:pending,message,done:offset+done,total:offset+total}:null;
    store.setSetting('paused-verification',pause);
    Object.assign(enrichment,{resume:pending.length,done:offset+done,total:offset+total,stopped,message,stage:''});
  }
  const savedAnalysis=new SavedAnalysis({store,apiKey:deepseekKey,fetcher:deepseekFetch,isBusy:()=>queue.running||queue.active.size>0||rechecks?.status().running||combinations?.status().running,onUsage:record=>recordUsage(USAGE_FILE,record)});
  const applyPlans=new ProjectApplyPlans({store,apiKey:deepseekKey,fetcher:deepseekFetch,isBusy:()=>queue.running||queue.active.size>0||batches?.starting||savedAnalysis.running||rechecks?.status().running||combinations?.status().running,onUsage:record=>recordUsage(USAGE_FILE,record)});
  // Only allow local batches when both the server and queue use local analysis.
  function requireBatchProvider() {
    if(enrichment.running)throw Error('Wait for the Instagram checks to finish.');
    if (batches && (researchProvider === 'deepseek' && !batches.local ||
        researchProvider === 'local' && localAIEnabled && batches.local)) return;
    throw Error('Batch analysis is unavailable. Check the research provider settings.');
  }
  // Background sync and handoffs must wait while the same browser checks previews.
  const researchBusy=()=>enrichment.running||queue.running||queue.active.size>0||batches?.starting||savedAnalysis.running||rechecks?.status().running||combinations?.status().running||applyPlans.status().running;
  // The hand-off downloads the real photo and video files into the Personafy folder.
  // handoffOptions lets tests point the hand-off at a temporary folder with stand-in
  // downloads. It is listed first so it can never replace the real settings after it.
  const referenceHandoff=new ReferenceHandoff({...handoffOptions,store,browser:browserSession,isBusy:researchBusy});
  const sync=new SavedSync({store,browser:browserSession,isBusy:()=>researchBusy()||referenceHandoff.running,handoff:referenceHandoff});
  const wishlist=new Wishlist({store,apiKey:key,quota:braveQuota,isBusy:()=>researchBusy()||sync.running||referenceHandoff.running});
  // Brave searches use the free monthly credit, so every search still shows a cost preview.
  const claims=new ClaimCheck({store,apiKey:deepseekKey,fetcher:deepseekFetch,quota:braveQuota,isBusy:researchBusy,onUsage:record=>recordUsage(USAGE_FILE,record)});
  let maintenance=Promise.resolve();
  const timer=setInterval(()=>{if(wishlist.running||sync.running||referenceHandoff.running)return;maintenance=sync.tick().then(()=>wishlist.tick()).catch(()=>{});},60000);timer.unref();
  // Keep a short owner-decision example for the next analysis prompt.
  const rememberDestination = (id, destination) => {
    const video = store.get(id);
    if (!video) return;
    const suggestion = destination === 'coachlab' ? video.result?.destinations?.coachlab : video.result?.destinations?.personafyReference;
    store.recordDestinationFeedback({ videoId: id, destination, action: 'sent', reason: suggestion?.reason || '', example: ((video.result?.title || video.title || '') + ' — ' + String(video.result?.summary || '')).slice(0, 480) });
  };
  const csrf = randomBytes(32).toString('hex');
  const coachlab=new CoachlabSender({store,remember:id=>rememberDestination(id,'coachlab'),url:(process.env.COACHLAB_URL||'').trim(),token:(process.env.COACHLAB_IMPORT_TOKEN||'').trim(),ownerEmail:process.env.COACHLAB_IMPORT_OWNER_EMAIL,...coachlabSettings});
  // Posts picked for Personafy during a batch start by themselves when it ends.
  let waitingRun=Promise.resolve();
  const waitingTimer=setInterval(()=>{if(!sync.running&&!wishlist.running)waitingRun=referenceHandoff.sendWaiting().catch(()=>false);},10000);waitingTimer.unref();
  let coachlabRun=Promise.resolve();
  // Once a minute, so a post leaves soon after its analysis is saved. The automatic send can be switched off on the page.
  const coachlabTimer=setInterval(()=>{coachlabRun=coachlab.tick().catch(()=>0);},60000);coachlabTimer.unref();
  // Check a single flagged link in idle time. Leave ambiguous pages alone for a day.
  // A sign-in warning pauses automatic checks until the owner checks links again.
  let checking=Promise.resolve();
  const reviewTimer=setInterval(()=>{
    if(!browserSession?.referenceMetadata||researchBusy()||sync.running||wishlist.running||referenceHandoff.running||coachlab.running||enrichment.stopped||enrichment.resume)return;
    // Visit overdue links first. Keep the clock across restarts and recheck hidden links weekly.
    const next=store.postChecks().filter(row=>['review','private','archived'].includes(row.state))
      .sort((a,b)=>(a.next||0)-(b.next||0))
      .find(row=>(row.next??(row.checked?row.checked+86400000:0))<=Date.now()&&store.checkVideo(row.id));
    if(!next)return;
    stopChecks=false;
    Object.assign(enrichment,{verifying:true,running:true,total:1,done:0,message:'Checking Instagram availability…'});
    // Idle checks can fill a missing preview just like a manual check.
    checking=verifyPosts({store,thumbnailRoot,browser:browserSession,ids:[next.id],advanced:true,active:()=>!stopChecks,onProgress:p=>Object.assign(enrichment,p)})
      .then(result=>saveProgress(result))
      .catch(()=>{enrichment.stopped='Check the Instagram connection before continuing.';})
      .finally(()=>{enrichment.running=false;});
  },300000);
  reviewTimer.unref();
  // Only the production library performs automatic cleanup, and only during idle periods.
  const cleanup={running:false,done:0,total:0};
  let cleaning=Promise.resolve(),closing=false,lastCleanup=0;
  const canClean=()=>!closing&&!researchBusy()&&!referenceHandoff.running&&!sync.running&&!coachlab.running;
  const cleanupTimer=setInterval(()=>{
    if(!cleanupEnabled||cleanup.running||!canClean()||Date.now()-lastCleanup<3600000)return;
    lastCleanup=Date.now();
    Object.assign(cleanup,{running:true,done:0,total:0});
    cleaning=releaseCopies({store,active:canClean,onProgress:p=>Object.assign(cleanup,p)})
      .catch(()=>{cleanup.paused=true;}).finally(()=>{cleanup.running=false;});
  },60000);
  cleanupTimer.unref();
  const server = createServer(async (req,res) => {
    const origin = `http://127.0.0.1:${server.address()?.port || port}`;
    const send = (status,body,type='application/json; charset=utf-8') => {
      res.writeHead(status,{'content-type':type,'cache-control':'no-store','x-content-type-options':'nosniff',
        'referrer-policy':'no-referrer','content-security-policy':"default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; frame-src 'none'; object-src 'none'; base-uri 'none'; frame-ancestors 'none'"});
      res.end(type.startsWith('application/json') ? JSON.stringify(body) : body);
    };
    try {
      if (req.headers.host !== new URL(origin).host) return send(403,{error:'Invalid local host'});
      const path = new URL(req.url,origin).pathname;
      if (req.method === 'GET') { const asset=await staticFiles(path); if(asset) return send(200,await readFile(asset.path),asset.type); }
      if(req.method==='GET'&&path.startsWith('/api/thumbnails/')){try{return send(200,await readThumbnail(thumbnailRoot,path.slice('/api/thumbnails/'.length)),'image/jpeg');}catch{return send(404,{error:'Thumbnail unavailable'});}}
      // Product pictures are proxied so the page never loads third-party images directly.
      if(req.method==='GET'&&path.startsWith('/api/shopping-image/')){try{const raw=decodeURIComponent(path.slice('/api/shopping-image/'.length));if(!wishlist.imageAllowed(raw))return send(404,{error:'Picture unavailable'});const image=await fetchShoppingImage(raw);return send(200,image.bytes,image.type);}catch{return send(404,{error:'Picture unavailable'});}}
      if (req.method === 'GET' && path === '/api/state') return send(200,{application:'instagram-research-library',cleanup,copyReceipts:store.db.prepare('SELECT count(*) AS posts, coalesce(sum(bytes),0) AS bytes FROM verified_personafy').get(),libraryFiles:store.setting('library-files',{}),savedSync:sync.status(),referenceHandoff:await referenceHandoff.status(),wishlist:wishlist.list(),instagramBrowser:browserSession?await browserSession.status():null,deepseekUsage:await readUsage(USAGE_FILE),videos:await thumbnailVideos(store.list(),thumbnailRoot),projects:store.projects().map(p=>({...p,draft:DRAFT_PROFILES[p.name]||null})),combinedPlans:store.combinations(),combining:combinations?.status()||{running:false},applyPlans:store.applyPlans(),applying:applyPlans.status(),destinationFeedback:store.destinationFeedback(),excludedCollections:store.excludedCollections(),researchCounts:researchCounts(store.list(),store.excludedCollections()),postChecks:store.postChecks(),enrichment:{...enrichment},rechecks:savedAnalysis.running?{running:true,project:'saved result',done:0,total:1,costUSD:0}:rechecks?.status()||{running:false},queue:queue.status(),csrf,localAIEnabled,researchProvider,splitAvailable:Boolean(batches?.local&&batches.apiKey),geminiReady:Boolean(batches?.gemini),braveConfigured:Boolean(key),braveQuota:braveQuota.status(),coachlab:{configured:coachlab.configured,auto:coachlab.auto,sends:store.coachlabSends()},paidApproval:false,batch:batches?await batches.status():null,spending:await usageSummary(USAGE_FILE),mediaCleanup:store.cleanupStats(),balance:balanceTracker?await balanceTracker.get():null,
        limitations:['Choose up to 25 videos. The next video downloads while the current one is analyzed; Instagram requests stay 20 seconds apart.','Windows speech/OCR is available; model reasoning and semantic claim verification remain incomplete.','No background operation after this server stops.','Approval records your decision; it does not modify a project.']});
      if (req.method !== 'POST') return send(404,{error:'Not found'});
      const token = Buffer.from(String(req.headers['x-research-token'] || ''));
      const expected = Buffer.from(csrf);
      if (req.headers.origin !== origin || token.length !== expected.length || !timingSafeEqual(token,expected)) return send(403,{error:'Reload this local dashboard before making changes'});
      if (!(req.headers['content-type'] || '').startsWith('application/json')) return send(415,{error:'JSON requests only'});
      const body = await readJson(req);
      if(path==='/api/instagram/connect'||path==='/api/instagram/confirm'){
        if(!browserSession)throw new Error('Browser capture is unavailable.');
        if(queue.status().active)throw new Error('Pause processing and wait for the active video to finish first.');
        queue.pause();return send(200,await browserSession[path.endsWith('connect')?'connect':'confirm']());
      }
      if (path === '/api/import') {
        if (!Array.isArray(body.files) || body.files.length < 1 || body.files.length > INPUT_LIMITS.importFilesPerRequest) throw new Error('Choose 1 to 10 extracted saved-post or collection files');
        const parsed = body.files.map(file => {
          if (typeof file.name !== 'string' || typeof file.content !== 'string') throw new Error('Invalid import file');
          return {name:file.name.slice(0,200),content:file.content,...parseExport(file.content,{filename:file.name})};
        });
        const results = parsed.map(file => ({filename:file.name,posts:file.items.length,collections:file.collections,warnings:file.warnings,...store.import(file.items,{hash:createHash('sha256').update(file.content).digest('hex'),filename:file.name})}));
        return send(200,{results});
      }
      if (path === '/api/links') {
        if (typeof body.links !== 'string' || body.links.length > 10000) throw new Error('Paste up to three Instagram links');
        const links = body.links.split(/\s+/).filter(Boolean);
        if (links.length < 1 || links.length > 3) throw new Error('Paste one to three links for this pilot');
        const collection = ['Pennywise','Personafy','Tech'].includes(body.collection) ? body.collection : undefined;
        const items = links.map(raw => ({...normalizePastedPostUrl(raw),title:'Instagram video',collections:collection?[collection]:[]}));
        const addedIds=items.filter(item=>!store.get(item.shortcode)).map(item=>item.shortcode);return send(200,{...store.import(items),ids:items.map(item=>item.shortcode),addedIds});
      }
      if(path==='/api/reference-handoff/settings')return send(200,referenceHandoff.configure(body.enabled,body.backfill));
      // Filing is local. Only a separate confirmed send can contact another app.
      // Retry returns failed items to waiting without starting a paid run.
      if(path==='/api/library/retry'){
        if(body.confirmed!==true||!Array.isArray(body.ids)||!body.ids.length||body.ids.length>25||researchBusy())throw Error('Choose up to 25 failed posts while the library is idle.');
        store.transaction(()=>{
          for(const id of new Set(body.ids)){
            if(store.get(id)?.status!=='failed')throw Error('The selection changed. Choose failed posts.');
            store.retry(id);
          }
        });
        return send(200,{message:'Returned to waiting. Exclusions still apply.'});
      }
      if(path==='/api/library/organize'){
        if(body.confirmed!==true)throw Error('Confirm your selection first.');
        if(referenceHandoff.running||coachlab.running||sync.running||enrichment.running)throw Error('Wait for the active check or send to finish.');
        const count=store.organize(body.ids,body.destination);
        return send(200,{message:body.destination==='trash'?'Moved '+count+' to Trash. Restore from Instagram checks and Trash.':'Updated '+count+' local links. Analysis settings unchanged.'});
      }
      // Manual Trash is reversible and separate from automatic removal checks.
      if(path==='/api/reference-handoff/trash'){
        if(body.confirmed!==true)throw Error('Confirm moving the selected posts to Trash.');
        if(researchBusy()||referenceHandoff.running||sync.running)throw Error('Wait for current work to finish before moving posts to Trash.');
        const count=store.trashHandoffs(body.ids);
        return send(200,{message:'Moved '+count+' to Trash. Restore them in Instagram checks and Trash.'});
      }
      // The stop button cannot interrupt paid analysis or unrelated work.
      if(path==='/api/posts/stop'){
        if(!enrichment.running||!enrichment.verifying)throw Error('No verification is running.');
        stopChecks=true;
        return send(200,{message:'Stopping after this page.'});
      }
      // Restoring simply makes the original row visible again.
      if(path==='/api/posts/restore'){
        if(typeof body.id!=='string'||!/^[-_a-zA-Z0-9]{1,64}$/.test(body.id))throw Error('Invalid post.');
        store.restorePost(body.id);
        return send(200,{message:'Post restored.'});
      }
      if(path==='/api/posts/enrich'||path==='/api/posts/verify'){
        if(!browserSession)throw Error('The Instagram browser is unavailable.');
        if(enrichment.running)throw Error('Captions and thumbnails are already loading.');
        // Say straight away if the Personafy capture files are unavailable.
        await browserSession.requireCapture?.();
        if(researchBusy()||sync.running||wishlist.running||referenceHandoff.running)throw Error('Wait for the current work to finish before loading captions.');
        // Resume only the saved list. Never let a browser supply a fake completed count.
        const verifying=path.endsWith('/verify');
        const paused=verifying?store.setting('paused-verification',null):null;
        if(paused&&body.ids)throw Error('Resume the paused Instagram check first.');
        const offset=paused?.done||0;
        const ids=paused?.ids||(Array.isArray(body.ids)?body.ids.filter(id=>typeof id==='string').slice(0,60):null);
        if(body.ids!==undefined&&(!Array.isArray(body.ids)||!body.ids.length||body.ids.some(id=>typeof id!=='string'||!/^[-_a-zA-Z0-9]{1,64}$/.test(id))))throw Error('Choose valid posts.');
        stopChecks=false;
        Object.assign(enrichment,{verifying:path.endsWith('/verify'),stage:'',covers:0});
        enrichment.running=true;enrichment.done=offset;enrichment.total=paused?.total||0;enrichment.stopped=null;enrichment.message='Loading captions and thumbnails slowly, one post at a time…';
        // Both actions share the browser lock and the dashboard progress display.
        const work=path.endsWith('/verify')?verifyPosts:enrichPosts;
        checking=work({store,browser:browserSession,thumbnailRoot,ids,advanced:true,active:()=>!stopChecks,
          repair:body.repair===true,onProgress:({done,total,stage,covers})=>Object.assign(enrichment,{done:offset+done,total:offset+total,stage,covers})})
          // Keep the count of links checked even when none of them returned a new cover.
          .then(result=>{if(verifying)return saveProgress(result,offset);enrichment.done=Math.max(enrichment.done,result.done);enrichment.total=result.total;enrichment.stopped=result.stopped;enrichment.message=result.message;})
          .catch(error=>{enrichment.stopped=error.message;enrichment.message=error.message;})
          .finally(()=>{enrichment.running=false;});
        return send(200,{message:work===verifyPosts?'Checking flagged links…':'Loading captions and thumbnails one at a time. This can take a few minutes.'});
      }
      if(path==='/api/reference-handoff/send'){if(sync.running||wishlist.running)throw Error('Wait for the current sync or price check to finish.');const ids=Array.isArray(body.ids)?body.ids:[],result=await referenceHandoff.sendSelected(ids);for(const id of ids)rememberDestination(id,'personafy_reference');return send(200,result);}
      if(path==='/api/destinations/feedback'){
        const video=store.get(body.videoId);
        if(!video)throw Error('Post not found.');
        const destination=body.destination==='coachlab'?'coachlab':'personafy_reference';
        const action=body.action==='not_coachlab'?'not_coachlab':body.action==='not_reference'?'not_reference':'';
        if(!action)throw Error('Choose Not a reference or Not for CoachLab.');
        if((destination==='coachlab')!==(action==='not_coachlab'))throw Error('That correction does not match the list.');
        const suggestion=destination==='coachlab'?video.result?.destinations?.coachlab:video.result?.destinations?.personafyReference;
        store.recordDestinationFeedback({videoId:video.id,destination,action,reason:suggestion?.reason||'',example:((video.result?.title||video.title||'')+' — '+String(video.result?.summary||'')).slice(0,480)});
        return send(200,{message:'Correction saved. Future analyses will use it as an example.'});
      }
      if(path==='/api/sent/back'||path==='/api/sent/hide'){
        const video=store.get(body.id);if(!video)throw Error('Post not found.');
        if(path==='/api/sent/hide'){store.setSentChoice(video.id,'hide');return send(200,{message:'Hidden. Find it under Sent posts.'});}
        referenceHandoff.takeOut(video.id);store.setSentChoice(video.id,'back');
        // Without this, a fighting post would be sent to CoachLab again a minute later.
        if(isFightPost(video,store.projects()))store.recordDestinationFeedback({videoId:video.id,destination:'coachlab',action:'not_coachlab',reason:'Brought back by the owner.',example:(video.result?.title||video.title||'').slice(0,480)});
        return send(200,{message:'The post is back in the Research Agent. The copy that was sent stays where it is.'});
      }
      if(path==='/api/coachlab/settings'){coachlab.setAuto(body.auto);return send(200,{message:body.auto?'Fighting and workout posts now go to CoachLab by themselves.':'Automatic sending to CoachLab is off.'});}
      // The page shows the count first; a run starts only from the confirming press.
      if(path==='/api/reference-handoff/older'){if(body.confirmed!==true)throw Error('Check the number of older posts, then confirm.');if(sync.running||wishlist.running)throw Error('Wait for the current sync or price check to finish.');return send(200,await referenceHandoff.sendOlder());}
      if(path==='/api/reference-handoff/retry'){if(sync.running||wishlist.running)throw Error('Wait for current sync or price checks to finish.');return send(200,await referenceHandoff.retry(body.id));}
      if(path==='/api/stop'&&referenceHandoff.running){referenceHandoff.stop();return send(200,{message:'Reference hand-off will stop safely.'});}
      if(referenceHandoff.running)throw Error('Wait for the reference hand-off to finish.');
      if(path==='/api/saved-sync/now'){if(wishlist.running)throw Error('Wait for the price check to finish.');return send(200,await sync.syncNow());}
      if(path==='/api/saved-sync/settings')return send(200,sync.configure(body));
      if(path==='/api/wishlist/confirm'){if(wishlist.running)throw Error('Wait for the price check to finish.');return send(200,wishlist.confirm(body));}
      // Finding matches costs one Serper search, so preview then confirm.
      if(path==='/api/wishlist/find/preview')return send(200,wishlist.prepareFind(body.id));
      if(path==='/api/wishlist/find/confirm'){if(wishlist.running)throw Error('Wait for the current price check to finish.');return send(200,await wishlist.find(body));}
      if(path==='/api/wishlist/track')return send(200,wishlist.track(body));
      if(path==='/api/wishlist/drops/dismiss')return send(200,wishlist.dismissDrops());
      if(sync.running||wishlist.running)throw Error('Wait for the saved-post or price check to finish.');
      if(path==='/api/posts/move'){if(savedAnalysis.running)throw Error('Wait for current research to finish.');store.moveToProject(body.id,body.projectId);return send(200,{message:'Project choice saved. No paid call.'});}
      if(path==='/api/posts/analyze/preview'||path.startsWith('/api/claims/')||path.startsWith('/api/projects/apply/')||path.startsWith('/api/projects/combine/')||path.startsWith('/api/projects/recheck/')||path==='/api/balance')needDeepSeek();
      if(path==='/api/posts/analyze/preview')return send(200,savedAnalysis.prepare(body.id));
      if(path==='/api/posts/analyze/confirm'){needDeepSeek();return send(200,await savedAnalysis.confirm(body));}
      if(savedAnalysis.running)throw Error('Wait for current research to finish.');
      if(path==='/api/claims/preview'){if(wishlist.running)throw Error('Wait for the price check to finish.');return send(200,claims.prepare(body.id,body.indexes));}
      if(path==='/api/claims/confirm'){if(wishlist.running)throw Error('Wait for the price check to finish.');return send(200,await claims.confirm(body));}
      if(path==='/api/projects/apply/preview')return send(200,await applyPlans.prepare({projectId:body.projectId,videoId:body.videoId}));
      if(path==='/api/projects/apply/confirm')return send(200,applyPlans.confirm({token:body.token,confirmed:body.confirmed}));
      if(path==='/api/projects/combine/preview'){if(!combinations)throw Error('Combining is unavailable.');return send(200,combinations.prepare(body.id,body.videoIds));}
      if(path==='/api/projects/combine/confirm'){if(!combinations)throw Error('Combining is unavailable.');return send(200,combinations.confirm(body));}
      if(path==='/api/collections/exclusion')return send(200,{excluded:store.setCollectionExcluded(body.name,body.excluded)});
      if(path==='/api/reference/override'){const video=store.get(body.id);if(!video||(!store.isExcluded(video)&&!visualReference(video)))throw Error('This item is not excluded or marked visual reference.');store.overrideReference(body.id);if(queue.running||queue.active.size||batches?.starting||rechecks?.status().running||combinations?.status().running)return send(200,{message:'Marked not reference and queued. Start a new batch when current work finishes.'});if(!batches)throw Error('Batch processing unavailable.');await batches.start({size:1,id:body.id});return send(200,{message:'Marked not reference; analysis started for this video only.'});}
      if(path==='/api/projects/save')return send(200,store.saveProject(body));
      if(path==='/api/projects/profile')return send(200,store.saveProjectProfile(body.id,body.what,body.uses));
      if(path==='/api/projects/delete'){store.deleteProject(body.id,body.confirmed);return send(200,{ok:true});}
      if(path==='/api/projects/recheck/preview'){if(combinations?.status().running)throw Error('Wait for combined plans to finish.');if(!rechecks)throw Error('Re-check unavailable.');return send(200,rechecks.prepare(body.id));}
      if(path==='/api/projects/recheck/confirm'){if(combinations?.status().running)throw Error('Wait for combined plans to finish.');if(!rechecks)throw Error('Re-check unavailable.');return send(200,rechecks.confirm(body));}
      if(path==='/api/posts/run/preview'||path==='/api/posts/run/confirm'){requireBatchProvider();if(!batches)throw Error('Processing is unavailable.');if(rechecks?.status().running||combinations?.status().running)throw Error('Wait for the current research to finish.');return send(200,path.endsWith('/preview')?batches.prepareSingle(body.id):await batches.confirmSingle(body));}
      // Only the local preparation pass is allowed here. Analysis still uses its own preview.
      if(path==='/api/batch/prepare'){
        if(researchBusy()||sync.running||wishlist.running||referenceHandoff.running)throw Error('Wait for other work to finish.');
        requireBatchProvider();
        return send(200,batches.prepareMedia(body));
      }
      if(path==='/api/batch/preview'){requireBatchProvider();return send(200,batches.prepareBatch(body));}
      if(path==='/api/start'){if(researchBusy())throw Error('Wait for the active research to finish.');if(combinations?.status().running)throw Error('Wait for combined plans to finish.');if(rechecks?.status().running)throw Error('Wait for the project re-check to finish.');requireBatchProvider();return send(200,await batches.start(body));}
      if(path==='/api/balance'){if(!balanceTracker)throw Error('Balance lookup is unavailable.');return send(200,await balanceTracker.refresh());}
      if(path==='/api/analyze')throw Error('Choose a collection and start a batch from My library.');
      if(path==='/api/pause'||path==='/api/stop'){rechecks?.stop();if(batches)batches.stop();else queue.pause();return send(200,queue.status());}
      if (path === '/api/retry') {if(queue.active.has(body.id))throw Error('Wait for this post to finish.');store.retry(body.id);return send(200,{ok:true});}
      if (path === '/api/review') {store.review(body.id,body.status);return send(200,{ok:true});}
      if (path === '/api/shutdown' && onShutdown) {send(200,{ok:true});setImmediate(()=>onShutdown());return;}
      if(path==='/api/coachlab/send')return send(200,await coachlab.send(Array.isArray(body.ids)?body.ids:[body.id],body.confirmLinks===true));
      return send(404,{error:'Not found'});
    } catch(e) { return send(e.status || 400,{error:e.message || 'Request failed'}); }
  });
  server.maintenanceClose=async()=>{closing=true;stopChecks=true;clearInterval(cleanupTimer);await cleaning;clearInterval(reviewTimer);await checking;clearInterval(timer);clearInterval(coachlabTimer);clearInterval(waitingTimer);await waitingRun;referenceHandoff.stop();await maintenance;await coachlabRun;await referenceHandoff.finished;};
  server.on('close',()=>{clearInterval(cleanupTimer);clearInterval(timer);clearInterval(reviewTimer);});
  return server;
}

export async function start() {
  const data = join(ROOT,'.research-data'); await mkdir(data,{recursive:true});
  const lockPath = join(data,'server.lock'); let lock;
  try {lock=await open(lockPath,'wx');} catch(e) {
    if (e.code !== 'EEXIST') throw e;
    const pid = Number(await readFile(lockPath,'utf8'));
    if (!Number.isInteger(pid) || pid<1) throw new Error('Invalid server.lock. Check whether the dashboard is running before removing it.');
    try {process.kill(pid,0);throw new Error('The research dashboard is already running.');} catch(probe) {if(probe.code !== 'ESRCH') throw probe;}
    await unlink(lockPath); lock=await open(lockPath,'wx');
  }
  await lock.writeFile(String(process.pid));
  let store,queue,server;
  const release=async()=>{await lock.close();await unlink(lockPath).catch(()=>{});};
  try {
    const port = Number(process.env.RESEARCH_PORT || 5199);
    if (!Number.isInteger(port) || port<1024 || port>65535) throw new Error('RESEARCH_PORT must be 1024–65535');
    // Two videos can be open at once: one downloading, one being analyzed. The queue never lets two do the same step.
    const parallel=process.env.RESEARCH_PROVIDER==='local'&&process.env.RESEARCH_LOCAL_AI==='1';
    const concurrency=2,pace=createInstagramPace();
    const browserSession=await createBrowserFallback();
    // Warm the cached browser status during startup so the first dashboard poll
    // does not wait on the Windows process scan.
    // If Personafy's capture files are missing, say so in the start-up window too.
    browserSession?.status?.().then(status=>{if(status.error)console.error(status.error);}).catch(()=>{});
    const localAIEnabled = process.env.RESEARCH_LOCAL_AI === '1';
    const researchProvider=process.env.RESEARCH_PROVIDER||'deepseek';
    if(!['deepseek','local','evidence'].includes(researchProvider))throw Error('Unknown research provider');
    const paidApproval=false;let batches;
    const baseAnalyze = researchProvider==='deepseek' ? evidence=>batches.analyze(evidence) : researchProvider==='local'&&localAIEnabled ? createLocalResearch({baseUrl:process.env.RESEARCH_LOCAL_AI_URL,model:process.env.RESEARCH_LOCAL_MODEL}) : researchProvider==='evidence' ? createEvidenceResearch() : async()=>{throw Error('Local analysis is disabled');};
    const analyze = researchProvider==='local' && localAIEnabled && process.env.RESEARCH_ACER_ON_DEMAND==='1' ? (await import('./acer-vision.mjs')).onDemand(baseAnalyze) : baseAnalyze;
    const extract = process.env.RESEARCH_ANALYZER_ENTRY ? createAnalyzer({entry:process.env.RESEARCH_ANALYZER_ENTRY}) : undefined;
    const nativeExtractionEnabled = process.platform === 'win32' && process.env.RESEARCH_WINDOWS_EXTRACTION !== '0';
    const nativeExtract = nativeExtractionEnabled ? createWindowsExtraction() : undefined;
    await cleanupStaleAttempts(join(data,'scratch'));
    store = new LibraryStore(process.env.RESEARCH_LIBRARY_FILE||join(data,'library.sqlite')); store.recover();
    const processPost=(job,signal,gate)=>{
      if(store.isExcluded(store.get(job.id))){
        return Promise.resolve({status:'skipped',result:{...(job.result||{}),
          summary:job.result?.summary||'Skipped: excluded collection',skipReason:'excluded_collection'}});
      }
      return processVideo(job,{
        scratchRoot:join(data,'scratch'),thumbnailRoot:join(data,'thumbnails'),
        cobaltUrl:'http://127.0.0.1:9100',signal,...gate,pace,extract,nativeExtract,cleanReady:!parallel,
        stopped:()=>Boolean(batches?.current?.stopped),onTimings:times=>!gate.prepareOnly&&store.addStepTimes(job.id,times),
        analyze:parallel?input=>batches.localAnalysis(input,analyze,process.env.RESEARCH_LOCAL_MODEL):analyze,
        ...(batches?.gemini?{watchVideo:input=>batches.watchVideo(input)}:{}),
        ...(batches?.backup?{describeVideo:input=>batches.describeVideo(input)}:{}),
        // Slideshows and photo posts use the same checked download as the Personafy hand-off.
        acquirePost:async({job,directory,page})=>{
          const got=await acquireReference(job,{directory,browser:page?{...browserSession,referenceMetadata:async()=>page}:browserSession});
          return {items:got.files.map(f=>({path:f.path,position:f.position,kind:got.kinds?.[f.position]})),reason:got.reason,page:got.meta};
        },
        acquireFallback:browserSession.acquire,readMetadata:url=>browserSession.postPreview(url)
      });
    };
    queue=new ResearchQueue(store,processPost,{
      // Only overlap remote text work. Local GPU tasks still use one slot.
      concurrency,overlapSummary:researchProvider==='deepseek',minIntervalMs:INSTAGRAM_GAP_MS,
      // A video already kept on this computer needs no download, so it does not wait for the Instagram pause.
      readyInput:id=>retainedInput(join(data,'retained-media'),id)
    });
    // Keep the optional key private to this batch controller, never in child process environments.
    let splitKey,splitFetch;
    if(parallel&&process.env.RESEARCH_SPLIT_AVAILABLE==='1'){
      const {parseEnv}=await import('node:util');
      splitFetch=await (await import('./split-request.mjs')).splitTransport();
      try{splitKey=parseEnv(await readFile(join(ROOT,'.env'),'utf8')).DEEPSEEK_API_KEY;}
      catch{console.warn('Optional DeepSeek split is unavailable. Local analysis is ready.');}
    }
    // The same key and sender serve every paid action. The key is passed directly, so child programs never see it.
    const deepseekKey=parallel?splitKey:process.env.DEEPSEEK_API_KEY,deepseekFetch=splitFetch||fetch;
    // Gemini is read the same private way. It stays off without a key, and when the offline launcher blocks the internet.
    let settings={};try{settings=(await import('node:util')).parseEnv(await readFile(join(ROOT,'.env'),'utf8'));}catch{}
    const geminiKey=(process.env.GEMINI_API_KEY||settings.GEMINI_API_KEY||'').trim(),offline=Boolean(globalThis[Symbol.for('research-tool.approved-text-request')]);
    // A vision model on this computer takes over when Gemini cannot help. RESEARCH_VIDEO_BACKUP=0 switches it off.
    // The queue has one analysis worker. Reuse its backup until the batch finishes.
    const backup=process.platform==='win32'&&process.env.RESEARCH_VIDEO_BACKUP!=='0'?createBackupWatcher({keepWarm:true}):null;
    // Keep inline posts under 8 MiB before base64. Larger posts use the file service.
    const gemini=geminiKey&&!offline?createVideoWatcher({apiKey:geminiKey,inlineBytes:8*1024*1024,...geminiModels(settings,process.env),store,backup:Boolean(backup)}):null;
    if(!geminiKey)console.log('Gemini video analysis is off: add GEMINI_API_KEY to the .env file in the Research Agent folder, then restart.');
    batches=new BatchController({gemini,backup,store,queue,local:researchProvider==='local'&&localAIEnabled,dataRoot:join(data,'batches'),apiKey:deepseekKey,fetcher:splitFetch,onUsage:record=>recordUsage(USAGE_FILE,record)});
    const rechecks=new ProjectRechecks({store,apiKey:deepseekKey,fetcher:deepseekFetch,isBusy:()=>queue.running||queue.active.size>0||batches.starting,onUsage:record=>recordUsage(USAGE_FILE,record)});
    const combinations=new ProjectCombinations({store,apiKey:deepseekKey,fetcher:deepseekFetch,isBusy:()=>queue.running||queue.active.size>0||batches.starting||rechecks.status().running,onUsage:record=>recordUsage(USAGE_FILE,record)});
    const balanceTracker=createBalanceTracker({apiKey:deepseekKey,file:join(data,'deepseek-balance.json')});
    let close;
    // The launcher starts the tool without the .env file, so these are read here, the same private way as the other keys.
    const pick=name=>(process.env[name]||settings[name]||'').trim(),coachlabSettings=offline?{url:'',token:''}:{url:pick('COACHLAB_URL'),token:pick('COACHLAB_IMPORT_TOKEN'),ownerEmail:pick('COACHLAB_IMPORT_OWNER_EMAIL')};
    server = createApp({cleanupEnabled:!offline&&!process.env.RESEARCH_LIBRARY_FILE,deepseekKey,deepseekFetch,store,queue,port,localAIEnabled,researchProvider,paidApproval,browserSession,batches,balanceTracker,rechecks,combinations,braveKey:offline?'':braveKey({...settings,...process.env}),coachlabSettings,braveQuota:new BraveQuota({file:join(data,'brave-usage.json'),limit:Number(process.env.BRAVE_FREE_SEARCHES_PER_MONTH)||1000}),onShutdown:()=>close()});
    await new Promise((done,fail)=>{server.once('error',fail);server.listen(port,'127.0.0.1',done);});
    console.log(`Research Library: http://127.0.0.1:${port}\nBatch mode: up to 25 videos per batch, one download and one analysis at a time. Research provider: ${researchProvider}; starts only from dashboard; optional split requires approval.\nStop with Ctrl+C. Media extraction is not complete research.`);
    let closing=false;
    close=async()=>{if(closing)return;closing=true;server.close();await server.maintenanceClose();server.closeIdleConnections();await queue.stop();await rechecks.close();await combinations.close();batches.end();await batches.pendingWrite;store.close();await release();};
    process.once('SIGINT',()=>close().then(()=>process.exit(0))); process.once('SIGTERM',()=>close().then(()=>process.exit(0)));
    return {server,store,queue,close};
  } catch(e) { if(queue)await queue.stop();if(store)store.close();await release();throw e; }
}
if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) start().catch(e=>{console.error(e.message);process.exitCode=1;});
