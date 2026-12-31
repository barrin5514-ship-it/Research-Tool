import {subject} from '../public/library-routing.mjs';
import {join,resolve,relative} from 'node:path';import {mkdir,lstat,readFile,rename,unlink,readdir} from 'node:fs/promises';import {randomUUID} from 'node:crypto';import {setTimeout as delay} from 'node:timers/promises';import {HANDOFF_ROOT,HANDOFF_SCHEMA_VERSION,POST_CODE,safeDirectory,safeMediaPath,validateMedia,atomicJSON,fileHash} from './reference-media.mjs';import {readPersonafyReferences} from './personafy-references.mjs';import {acquireReference} from './reference-acquisition.mjs';import {unreadableNote} from './saved-sync.mjs';
// A slow pace, so Instagram is never sent requests in quick succession.
export const HANDOFF_GAP_MS=60_000;      // between one post and the next
export const PAGE_PAUSE_MS=20_000;       // before one post's page is opened a second time
export const OLDER_GAP_MS=20_000;        // between two older posts sent with the button
export const OLDER_LIMIT=30;             // older posts sent per press
export const MAX_EMPTY_IN_A_ROW=3;       // stop after this many posts in a row save nothing
// The reason given when a saved copy cannot be found or opened (used to mark a post down, and to recognise it when the files come back).
const MISSING_COPY='The saved copy is missing or no longer opens.';
const BROWSER_NOT_READY="The Research Tool's own Instagram browser was open or busy, or its sign-in was not confirmed. Close that window, then retry.";
// Turns a hand-off error into a short reason the owner can act on.
// Why an automatic check stopped, in one short line without file paths.
function stopReason(error){const plain=handoffReason(error);const text=String(plain||error?.message||'unknown problem').replace(/(['"])(?:[A-Za-z]:[\\/]|\/)[^'"]*\1/g,'(a file)').replace(/[A-Za-z]:[\\/].*$/gm,'(a file)').replace(/\/(?:Users|home)\/.*$/gm,'(a file)').replace(/\s+/g,' ').trim().slice(0,240);return /[.!?]$/.test(text)?text:text+'.';}
function handoffReason(error){
 // A missing Personafy file already has a plain explanation; show it unchanged.
 if(error?.dependencyMissing)return error.message;
 // Checked first: these are the tool's own browser messages. They mention "sign-in"
 // even though Instagram said nothing.
 if(error?.handoffStop||error?.code==='BROWSER_BUSY'||!error?.safetyStop&&/sign-in browser|browser is busy/i.test(String(error?.message||'')))return BROWSER_NOT_READY;
 if(error?.safetyStop)return 'Instagram needs a sign-in or security check. Open the research browser and check your account before retrying.'+(error.signal?' What the tool saw: '+error.signal+'.':'');
 if(/did not load the post page/i.test(String(error?.message||'')))return String(error.message).slice(0,200);
 const message=String(error?.message||'');
 // The tool's own plain message about its list; it contains the word "folder", which the check further down would wrongly match.
 if(/^The hand-off master list/.test(message))return message;
 // The page reader's own messages. They contain the word "link", which the folder check further down would wrongly match.
 if(/Saved page|saved collection could not be found/i.test(message))return 'The Instagram Saved page did not open properly ('+message.slice(0,120).replace(/\.$/,'')+'). Try again in a few minutes; if it keeps happening, check the sign-in in the research browser.';
 if(/recording was unavailable|recording timed out|no usable media|preview/i.test(message))return 'Instagram did not return a playable recording. The post may be photo-only, private, or the sign-in needs refreshing.';
 if(/login|sign in|sign-in|confirm/i.test(message))return 'Instagram sign-in is required. Sign in through Research Agent, confirm, then retry.';
 if(/busy|window/i.test(message))return 'Close the Research Agent Instagram browser window, then retry.';
 if(/cobalt|could not download|refused|no usable/i.test(message))return 'The media download was refused. Check Instagram access, then retry.';
 if(/size|limit/i.test(message))return 'The media is larger than the hand-off size limit.';
 if(/folder|directory|unsafe|link|junction/i.test(message))return 'The hand-off folder is unavailable or unsafe.';
 if(/decode|cannot be opened|no usable image|duration|media file/i.test(message))return 'The downloaded file could not be validated as complete media.';
 const detail=String(error?.message||'').replace(/https?:\/\/\S+/g,'[link]').replace(/\s+/g,' ').trim().slice(0,160);
 return detail?'The media could not be handed off safely: '+detail:'The media could not be handed off safely. Retry when Instagram access and the folder are available.';
}
// Turns a date text into a number for sorting. Missing or unreadable dates give null, so they go last.
const when=value=>{const time=Date.parse(value||'');return Number.isFinite(time)?time:null;};
// Newest first: by the date Instagram says it was posted; if that is missing, the date it was saved;
// undated posts go last; ties are settled by the post code, so the list never jumps around.
export function newestFirst(a,b){const ta=when(a.postedAt)??when(a.savedAt),tb=when(b.postedAt)??when(b.savedAt);if(ta!==tb){if(ta===null)return 1;if(tb===null)return -1;return tb-ta;}return String(a.code).localeCompare(String(b.code));}
export class ReferenceHandoff{
 constructor({store,browser,root=HANDOFF_ROOT,audit=readPersonafyReferences,acquire=acquireReference,validate=validateMedia,now=Date.now,wait=delay,isBusy=()=>false,writePostIndex=atomicJSON}={}){Object.assign(this,{store,browser,root:resolve(root),audit,acquire,validate,now,wait,isBusy,writePostIndex});/* Posts whose files passed the full check but whose own index.json could not be rewritten: repaired locally later, never downloaded again. */this.repairable=new Set();this.running=false;this.cache=new Map();this.auditCache=new Map();this.stopping=false;store.db.exec('CREATE TABLE IF NOT EXISTS reference_handoffs(code TEXT PRIMARY KEY,record_json TEXT NOT NULL);');/* An earlier version kept the reason for a stop only in its message; keep it, so the page can still say why. */const saved=this.settings();if(!saved.enabled&&!saved.offReason&&/^Reference hand-off stopped: /.test(saved.message||''))store.setSetting('reference-handoff',{...saved,offReason:saved.message.replace(/^Reference hand-off stopped: /,'').replace(/ Turn it on again after checking\.$/,'')});/* Every post classified as a visual reference is queued here, whichever button started its analysis. */store.onVisualReference=code=>this.queuePost(code);}
 settings(){return this.store.setting('reference-handoff',{enabled:false,lastSynced:null,message:'Reference hand-off is off.'});}
 // backfill (owner, 20 Dec 2026): automatic checks also send older posts, in the places they have left. Left out, the saved choice is kept.
 // why: the reason shown on the page while the hand-off is off.
 configure(enabled,backfill,why='You switched it off.'){if(typeof enabled!=='boolean')throw Error('Choose whether reference hand-off is on.');if(backfill!==undefined&&typeof backfill!=='boolean')throw Error('Choose whether older reference posts are sent.');if(backfill!==undefined)this.store.setSetting('reference-handoff',{...this.settings(),backfill});if(enabled)this.stopping=false;if(enabled)this.store.setCollectionExcluded('reference',true);const before=this.settings();/* Saving "off" again keeps a warning as the reason. */const offReason=enabled?null:!before.enabled&&before.offReason&&why==='You switched it off.'?before.offReason:why;this.store.setSetting('reference-handoff',{...before,enabled,offReason,message:enabled?'Reference hand-off is on. It runs with saved-post auto-sync.':'Reference hand-off is off.'});return this.settings();}
 // Every saved hand-off, newest first (this order feeds both index.json and the on-screen list).
 // Do not retry a trashed link, even during automatic backfill.
 // Keep hidden posts out of handoffs until restored.
 rows(){return this.store.db.prepare("SELECT record_json FROM reference_handoffs WHERE code NOT IN (SELECT id FROM post_checks WHERE state IN ('trash','private','archived')) ORDER BY code").all().map(r=>JSON.parse(r.record_json)).sort(newestFirst);}
 save(record){if(!POST_CODE.test(record.code))throw Error('Invalid post code.');this.store.db.prepare('INSERT OR REPLACE INTO reference_handoffs VALUES(?,?)').run(record.code,JSON.stringify(record));}
 active(){return !this.stopping&&this.settings().enabled;}
 async good(record,{probe=true,anyIndexStatus=false,fresh=false}={}){if(record.status!=='Done'||!record.complete||!record.files?.length||record.files.length!==record.expectedItems)return false;try{const folder=await safeDirectory(join(this.root,record.code));for(const file of record.files){const safe=await safeMediaPath(folder,file.name);if(file.bytes!==safe.info.size||file.validatedMtime!==undefined&&file.validatedMtime!==safe.info.mtimeMs)return false;const key=safe.path+':'+safe.info.size+':'+safe.info.mtimeMs;if(probe&&(fresh||!this.cache.has(key))){await this.validate(safe.path);if(await fileHash(safe.path)!==file.sha256)return false;this.cache.set(key,true);}}const indexPath=join(folder,'index.json');const info=await lstat(indexPath);if(info.isSymbolicLink()||!info.isFile())return false;const index=JSON.parse(await readFile(indexPath,'utf8'));return index.postCode===record.code&&(anyIndexStatus||index.status==='Done');}catch{return false;}}
 // A post that was marked "missing" (for example, checked before its files were copied to a new computer) counts as Done again once every file
 // passes the full check again: size, date and SHA-256, always re-read (never a remembered check; Codex review of 802b0bc). Nothing is downloaded
 // and Instagram is not contacted. Sync, Retry and Send run it before choosing what to download, so a recovered post is never fetched again.
 async restoreMissing(){let restored=0;this.repairable=new Set();for(const record of this.rows()){if(record.status!=='Incomplete'||record.reason!==MISSING_COPY)continue;const candidate={...record,status:'Done',complete:true,reason:null};if(!await this.good(candidate,{probe:true,anyIndexStatus:true,fresh:true}))continue;/* The post's own index.json is written first; only if that works is the post Done again (Codex review of e4911cf). */try{const folder=await safeDirectory(join(this.root,candidate.code));await this.writePostIndex(join(folder,'index.json'),{schemaVersion:HANDOFF_SCHEMA_VERSION,postCode:candidate.code,sourceUrl:candidate.url,...candidate});}catch{this.repairable.add(candidate.code);continue;}this.repairable.delete(candidate.code);this.save(candidate);restored++;}return restored;}
 // Reference posts in the library that were never sent, so the page can offer them.
 waiting(){const recorded=new Set(this.rows().map(r=>r.code));return this.olderPosts().map(p=>p.code).filter(code=>!recorded.has(code));}
 async status(){if(!this.running&&(await this.restoreMissing().catch(()=>0)||await this.outOfOrder()))await this.index().catch(()=>{});const rows=[],known=this.handledCodes();let changed=false;for(const original of this.rows().filter(r=>r.status==='Done'||r.manual||!known.has(r.code))){let record=original;if(!this.running&&record.status==='Done'&&!await this.good(record,{probe:false})){record={...record,status:'Incomplete',complete:false,automaticRetryUsed:false,reason:MISSING_COPY};this.save(record);changed=true;try{const folder=await safeDirectory(join(this.root,record.code));await atomicJSON(join(folder,'index.json'),{schemaVersion:HANDOFF_SCHEMA_VERSION,postCode:record.code,sourceUrl:record.url,...record});}catch{}}rows.push(record);}if(changed)await this.index().catch(()=>{});const settings=this.settings();return {...settings,running:this.running,progress:this.running?this.progress||null:null,/* Picked by the owner and still on their way. */sending:[...new Set([...this.queued(),...rows.filter(r=>this.running&&this.sending?.has(r.code)&&r.status!=='Failed').map(r=>r.code)])],queued:this.queued(),root:this.root,sent:rows.filter(r=>r.status==='Done').length,failed:rows.filter(r=>r.status==='Failed').length,incomplete:rows.filter(r=>r.status==='Incomplete').length,items:rows,waiting:this.waiting(),older:this.olderCount(),offReason:settings.enabled?null:settings.offReason||'It has not been switched on yet.',audit:this.store.setting('personafy-reference-audit-summary',null)};}
 // True when the master list on disk is not in today's newest-first order (an index.json written before 20 Dec 2026 is sorted by post code). It is
 // then rewritten once, even when every post is healthy (Codex review of 802b0bc). A missing or unreadable list is left to the normal paths.
 async outOfOrder(){try{const master=JSON.parse(await readFile(join(this.root,'index.json'),'utf8'));const onDisk=(master.posts||[]).map(p=>p.postCode),wanted=(await this.masterPosts()).map(p=>p.postCode);return onDisk.length!==wanted.length||onDisk.some((code,i)=>code!==wanted[i]);}catch(error){/* A missing list is rebuilt when posts are recorded (Codex audit, 20 Dec 2026); an unreadable one is still left alone. */return error?.code==='ENOENT'&&this.rows().length>0;}}
 // Writes the master list of every hand-off. Like each post file, it carries the shared format version.
 async index(){await safeDirectory(this.root,{create:true});await atomicJSON(join(this.root,'index.json'),{schemaVersion:HANDOFF_SCHEMA_VERSION,kind:'personafy-reference-handoff',updatedAt:new Date(this.now()).toISOString(),posts:await this.masterPosts()});}
 // The master list's posts: every post this database knows, plus any post already listed on disk that it does not know (a new computer whose database
 // is still being restored). Hand-off records are never deleted, so a listed post is never dropped by a rewrite (Codex review of 4a604f4). Newest first.
 async masterPosts(){const rows=this.rows(),known=new Set(rows.map(r=>r.code));const posts=rows.map(r=>({postCode:r.code,sourceUrl:r.url,status:r.status,reason:r.reason||null,caption:r.caption||'',postedAt:r.postedAt||null,postType:r.postType||null,index:r.code+'/index.json',savedAt:r.savedAt||null,automaticRetryUsed:Boolean(r.automaticRetryUsed)}));let kept=[],master,found=true;/* Only a missing list counts as empty. A list that exists but cannot be read or parsed stops the rewrite, so posts only it names are never lost (Codex review of 1decbcf). */try{master=JSON.parse(await readFile(join(this.root,'index.json'),'utf8'));}catch(error){if(error?.code!=='ENOENT')throw Error('The hand-off master list (index.json) could not be read, so it was left as it is. Check the hand-off folder.');found=false;}/* Any list that exists, even one holding null, false, 0 or "", must hold a post list (Codex review of 384a9b8). */if(found){if(!master||typeof master!=='object'||!Array.isArray(master.posts))throw Error('The hand-off master list (index.json) has no post list, so it was left as it is. Check the hand-off folder.');kept=master.posts.filter(p=>p&&typeof p.postCode==='string'&&POST_CODE.test(p.postCode)&&!known.has(p.postCode));}const seen=new Set();kept=kept.filter(p=>!seen.has(p.postCode)&&seen.add(p.postCode));return [...posts,...kept].sort((a,b)=>newestFirst({code:a.postCode,postedAt:a.postedAt,savedAt:a.savedAt},{code:b.postCode,postedAt:b.postedAt,savedAt:b.savedAt}));}
 // A post is handled only if Personafy really has a good copy (goodCodes, from the check of its files) or our own hand-off is Done.
 // status() and every run turn Done into Incomplete when the files are no longer there. The lists saved by earlier versions
 // ("reference-handoff-baseline" and "reference-handoff-handled") named posts that were never checked, so they are no longer read.
 // Never put a verified import back in the automatic or older-reference queue.
 handledCodes(){return new Set([...this.store.db.prepare("SELECT id FROM post_checks WHERE state IN ('trash','private','archived') UNION SELECT id FROM verified_personafy").all().map(row=>row.id),...(this.store.setting('personafy-reference-audit-summary',{}).goodCodes||[]),...this.rows().filter(r=>r.status==='Done').map(r=>r.code)]);}
 // Posts the owner marked "Not reference", with either button.
 // Respect owner filing and avoid placing food or exercise clips in automatic visual sends.
 notReference(){
  const blocked=new Set(this.store.db.prepare("SELECT video_id AS code FROM destination_feedback WHERE destination='personafy_reference' AND action='not_reference' UNION SELECT video_id FROM research_overrides").all().map(r=>r.code));
  for(const id of Object.keys(this.store.setting('library-files',{})))blocked.add(id);
  for(const v of this.store.list())if(['food','coachlab'].includes(subject(v)))blocked.add(v.id);
  return blocked;
 }
 // Older references still to send, read from the local library, so nothing depends on how far Instagram scrolls: posts in the "reference"
 // collection and posts classified as a visual reference. Never-tried posts come first; failed ones go last, the least recently tried first.
 olderPosts(){const handled=this.handledCodes(),not=this.notReference(),records=new Map(this.rows().map(r=>[r.code,r]));const tried=code=>records.get(code)?.attempts?Date.parse(records.get(code).lastAttempt)||1:0;
  return this.store.db.prepare("SELECT id AS code,url,title FROM videos WHERE id IN (SELECT video_id FROM memberships WHERE lower(trim(name))='reference') OR (status='skipped' AND json_extract(result_json,'$.skipReason')='visual_reference') ORDER BY created_at DESC,id").all()
   .filter(p=>POST_CODE.test(p.code)&&!handled.has(p.code)&&!not.has(p.code)&&!this.repairable.has(p.code)).sort((a,b)=>tried(a.code)-tried(b.code));}
 olderCount(){const posts=this.olderPosts(),failed=new Set(this.rows().filter(r=>r.status==='Failed').map(r=>r.code));return {count:posts.length,failedBefore:posts.filter(p=>failed.has(p.code)).length,perRun:OLDER_LIMIT,gapSeconds:OLDER_GAP_MS/1000};}
 // Puts one post in line for the next check. Nothing is downloaded here, and nothing is queued while the hand-off is off.
 queuePost(code){if(!this.settings().enabled||!POST_CODE.test(code)||this.handledCodes().has(code)||this.notReference().has(code)||this.rows().some(r=>r.code===code))return false;const video=this.store.get(code);if(!video)return false;this.save({code,url:video.url,caption:video.title,status:'Incomplete',reason:'Not tried yet. The next check sends it.',automaticRetryUsed:false,attempts:0,files:[]});return true;}
 // A post that only the list on disk names (a new computer whose database is still being restored) counts as Done if its saved files pass
 // the full check. Nothing is downloaded.
 async adoptFromDisk(){const known=new Set(this.rows().map(r=>r.code));for(const {postCode} of await this.masterPosts()){if(known.has(postCode))continue;try{const {schemaVersion,postCode:code,sourceUrl,...record}=JSON.parse(await readFile(join(await safeDirectory(join(this.root,postCode)),'index.json'),'utf8'));if(record.code===postCode&&await this.good(record,{fresh:true}))this.save(record);}catch{}}}
 // Reads Personafy's own library (read-only), remembers which posts it really has, and returns every handled post.
 async personafy(){this.auditCache.clear();const report=await this.audit({cache:this.auditCache});this.store.setSetting('personafy-reference-audit-summary',{database:report.database,mediaRoot:report.mediaRoot,checkedAt:report.checkedAt,codes:report.posts.map(p=>p.code),goodCodes:report.posts.filter(p=>p.good).map(p=>p.code)});return this.handledCodes();}
 async attempt(record,{automatic=false,manual=false}={}){if(!this.active()&&!manual)return;record={...record,status:'Incomplete',reason:'The hand-off is being prepared.',attempts:(record.attempts||0)+1,automaticRetryUsed:automatic||Boolean(record.automaticRetryUsed),lastAttempt:new Date(this.now()).toISOString()};this.save(record);let temporary,folder;
 try{folder=await safeDirectory(join(this.root,record.code),{create:true});await atomicJSON(join(folder,'index.json'),{schemaVersion:HANDOFF_SCHEMA_VERSION,postCode:record.code,sourceUrl:record.url,caption:record.caption||'',postedAt:record.postedAt||null,...record});temporary=join(folder,'.incoming-'+randomUUID());await mkdir(temporary);
   // Download the real photo/video files (Cobalt first, then the signed-in browser).
   // A hand-picked send keeps going unless you press Stop, even when the automatic
   // hand-off switch is off. An automatic send also stops if the switch is turned off.
   const keepGoing=()=>manual?!this.stopping:this.active();
   const result=await this.acquire(record,{directory:temporary,browser:this.browser,active:keepGoing,pause:()=>this.wait(PAGE_PAUSE_MS)});if(!keepGoing())throw Error('Hand-off was turned off.');const files=[];let refused=false;for(const item of result.files){if(item.full===false)refused=true;try{const safe=await safeMediaPath(temporary,relative(temporary,item.path)),valid=await this.validate(safe.path);/* Refuse a file of a different kind from the one Instagram lists at this position, such as a picture where it lists a video. */const wanted=result.kinds?.[item.position];if(wanted&&valid.kind!==wanted){refused=true;result.complete=false;result.reason='Item '+item.position+' is a '+(wanted==='video'?'video':'picture')+' on Instagram, but the saved file was a '+(valid.kind==='video'?'video':'picture')+', so it was refused.';continue;}if(valid.kind==='video'&&result.expectedMs&&Math.abs(valid.durationSeconds*1000-result.expectedMs)>Math.max(100,result.expectedMs*.02)){refused=true;result.complete=false;}const name='media-'+String(item.position).padStart(2,'0')+'.'+valid.extension,destination=join(folder,name);try{const old=await lstat(destination);if(old.isSymbolicLink()||!old.isFile())throw Error('Unsafe destination file.');}catch(e){if(e.code!=='ENOENT')throw e;}const sha256=await fileHash(safe.path);await rename(safe.path,destination);files.push({name,position:item.position,...valid,sha256,validatedMtime:safe.info.mtimeMs,validatedAt:new Date(this.now()).toISOString()});}catch{refused=true;result.complete=false;result.reason='One or more media files could not be opened completely.';}}
 const previous=record.files||[];
 /* A retry that got only some slides keeps the slides already saved at the other positions, if their file is still there at the size recorded
    (Codex audit, 20 Dec 2026). The post is Done when every position is filled and nothing in this attempt was refused. */
 /* A kept slide must still be listed by Instagram (its position within today's count), pass the full check again (decode, kind, size and
    SHA-256), and match the kind Instagram lists there (Codex review of a514cc2). */
 const fresh=files.length;let kept=0;for(const old of previous){/* An unknown count this time (null) keeps every verified slide; a confirmed smaller count drops the positions past it (Codex review of 03abc7e). */const countKnown=Number.isInteger(result.expected)&&result.expected>0;if(!Number.isInteger(old.position)||old.position<1||countKnown&&old.position>result.expected||files.some(f=>f.position===old.position)||!/^media-\d+\.(?:jpg|png|webp|gif|bmp|mp4|webm)$/.test(old.name))continue;try{const path=join(folder,old.name),info=await lstat(path);if(!info.isFile()||info.isSymbolicLink()||info.size!==old.bytes)continue;const valid=await this.validate(path);const wanted=result.kinds?.[old.position];if(valid.kind!==old.kind||wanted&&valid.kind!==wanted||await fileHash(path)!==old.sha256)continue;files.push(old);kept++;}catch{}}files.sort((a,b)=>a.position-b.position);
 const filled=files.length===result.expected&&files.every((f,i)=>f.position===i+1);
 /* Done as before, or, only when slides were kept from an earlier attempt, once every position is filled and nothing here was refused. */
 const complete=fresh>0&&!refused&&(result.complete&&files.length===result.expected||kept>0&&filled);
 // Say what kind of post this is, based on the files actually saved (replaces any old value).
 const postType=Math.max(files.length,Number(result.expected)||0)>1?'carousel':files[0]?(files[0].kind==='video'?'video':'photo'):null;
 record={...record,postType,status:complete?'Done':(files.length||result.photoOnly)?'Incomplete':'Failed',reason:complete?null:result.reason||'No usable full media could be confirmed.',caption:result.meta?.caption||'',captionSource:result.meta?.captionSource||'not_available',postedAt:result.meta?.postedAt||null,savedAt:new Date(this.now()).toISOString(),method:result.method,expectedItems:result.expected,complete,files};await atomicJSON(join(folder,'index.json'),{schemaVersion:HANDOFF_SCHEMA_VERSION,postCode:record.code,sourceUrl:record.url,...record});this.save(record);/* The post itself is done and saved; a master list that cannot be read is reported, never a reason to undo the post (Codex review of 384a9b8). */await this.index().then(()=>{this.indexProblem=null;},error=>{this.indexProblem=error?.message||'The hand-off master list could not be updated.';this.say(this.indexProblem);});if(files.length)for(const old of previous){if(files.some(f=>f.name===old.name)||!/^media-\d+\.(?:jpg|png|webp|gif|bmp|mp4|webm)$/.test(old.name))continue;try{await safeDirectory(folder);const obsolete=join(folder,old.name),info=await lstat(obsolete);if(info.isFile()&&!info.isSymbolicLink())await unlink(obsolete);}catch{}}
 }catch(error){
   // A busy browser would fail every later post too, so it ends the run.
   if(error?.code==='BROWSER_BUSY')error.handoffStop=true;
   record.status=record.files?.length?'Incomplete':'Failed';record.complete=false;record.reason=handoffReason(error);this.save(record);if(folder)await atomicJSON(join(folder,'index.json'),{schemaVersion:HANDOFF_SCHEMA_VERSION,postCode:record.code,sourceUrl:record.url,caption:record.caption||'',postedAt:record.postedAt||null,...record}).catch(()=>{});if(error.handoffStop)throw error;if(error.safetyStop){this.configure(false,undefined,record.reason);const setting=this.store.setting('saved-sync',{});this.store.setSetting('saved-sync',{...setting,enabled:false,message:record.reason});}await this.index().catch(()=>{});if(error.safetyStop)throw error;
 }finally{if(temporary){try{for(const name of await readdir(temporary)){const path=join(temporary,name),info=await lstat(path);if(info.isFile()&&!info.isSymbolicLink())await unlink(path);}const {rmdir}=await import('node:fs/promises');await rmdir(temporary);}catch{}}}}
 async sync(){if(!this.active()||this.running||this.isBusy())return;this.running=true;this.progress=null;this.cache.clear();try{await this.browser?.requireCapture?.();await safeDirectory(this.root,{create:true});await this.adoptFromDisk();for(const row of this.rows())if(row.status==='Done'&&!await this.good(row))this.save({...row,status:'Incomplete',complete:false,automaticRetryUsed:false,reason:MISSING_COPY});if(await this.restoreMissing())await this.index();const known=await this.personafy();
 // Do not automatically retry a link the owner has since filed elsewhere.
 for(const code of this.notReference())known.add(code);
 const retries=this.rows().filter(r=>!known.has(r.code)&&!this.repairable.has(r.code)&&['Failed','Incomplete'].includes(r.status)&&!r.automaticRetryUsed).slice(0,30);const handled=new Set([...known,...this.repairable]);const recorded=new Set(this.rows().map(r=>r.code));/* Older posts come from the library, so this scan only looks for new ones and stops at a reference post the library already has. */const inLibrary=new Set(this.store.db.prepare("SELECT DISTINCT video_id AS code FROM memberships WHERE lower(trim(name))='reference'").all().map(r=>r.code));const found=retries.length<30?await this.browser.collectSaved({collection:'reference',limit:30-retries.length,known:id=>handled.has(id)||inLibrary.has(id)&&!recorded.has(id),/* Posts this hand-off already recorded are read past, not a stop: posts sent by hand sit above older ones that were never sent (25 Dec 2026). */skip:id=>recorded.has(id),active:()=>this.active()}):{items:[]};if(!this.active())return;const items=[...(found.items||[]),...(found.handledPost?[found.handledPost]:[])];this.store.import(items.map(p=>({...p,collections:['reference']})));
 // New arrivals can supply a food or exercise title for the first time.
 for(const code of this.notReference())handled.add(code);
 /* A post saved but never tried (an early stop) is a first try, not its automatic retry (Codex review of ff38c42). */const jobs=[...retries.map(record=>({record,automatic:(record.attempts||0)>0}))];for(const item of found.items||[]){const old=this.rows().find(r=>r.code===item.shortcode);if(handled.has(item.shortcode)||old||jobs.some(j=>j.record.code===item.shortcode))continue;const record={code:item.shortcode,url:item.originalUrl||item.url,status:'Incomplete',reason:'Not tried yet. The next check sends it.',automaticRetryUsed:false,attempts:0,files:[]};this.save(record);jobs.push({record,automatic:false});}
 /* Older posts fill the places left, if the owner turned that on. */
 if(this.settings().backfill&&jobs.length<30&&this.active()){const chosen=new Set(jobs.map(j=>j.record.code)),recordedNow=new Set(this.rows().map(r=>r.code));for(const post of this.olderPosts().filter(p=>!chosen.has(p.code)&&!recordedNow.has(p.code)).slice(0,30-jobs.length)){const record={code:post.code,url:post.url,status:'Incomplete',automaticRetryUsed:false,attempts:0,files:[],backfill:true};this.save(record);jobs.push({record,automatic:false});}}
 /* Like Send and Retry, an automatic check stops after three posts in a row save nothing (Codex audit, 20 Dec 2026). */let empty=0,careful=null;const batch=jobs.slice(0,30);for(const [index,job] of batch.entries()){if(index&&this.active()){this.progress={tried:index,total:batch.length,code:null,since:this.now()};await this.wait(HANDOFF_GAP_MS);}if(!this.active())break;this.progress={tried:index,total:batch.length,code:job.record.code,since:this.now()};await this.attempt(job.record,{automatic:job.automatic});empty=this.rows().find(r=>r.code===job.record.code)?.status==='Failed'?empty+1:0;if(empty>=MAX_EMPTY_IN_A_ROW&&index<batch.length-1){careful='Three posts in a row saved nothing, so the tool stopped to be careful. Check Instagram in the research browser.';break;}}this.store.setSetting('reference-handoff',{...this.settings(),lastSynced:new Date(this.now()).toISOString(),message:(careful||'Reference check finished. No research calls were made.')+unreadableNote(found.unreadable)});await this.index();this.store.logCheck('reference-handoff',{posts:jobs.length,message:'Reference check completed.'});
 }catch(error){const missing=error?.dependencyMissing?error.message:null;/* The real reason is kept, in plain words and without file paths (Codex audit, 20 Dec 2026). */const reason=missing||stopReason(error);const finished=new Date(this.now()).toISOString();
  /* Only a login or security warning from Instagram switches anything off (owner, 25 Dec 2026). Any other problem ends this check only, and the next one runs as usual. */
  if(error?.safetyStop){this.configure(false,undefined,reason);this.store.setSetting('reference-handoff',{...this.settings(),lastSynced:finished,message:'Reference hand-off stopped: '+reason+' Turn it on again after checking.'});const setting=this.store.setting('saved-sync',{});this.store.setSetting('saved-sync',{...setting,enabled:false,message:'Auto-sync stopped because the reference hand-off needs attention: '+reason});}
  else this.store.setSetting('reference-handoff',{...this.settings(),lastSynced:finished,message:'The last check could not finish: '+reason+(this.settings().enabled?' The hand-off is still on and tries again at the next check.':'')});
  this.store.logCheck('reference-handoff',{message:'Reference check stopped safely: '+reason});}finally{this.running=false;/* Stop applies to this run only; the next scheduled check runs normally (Codex audit, 20 Dec 2026). The caller reads stopping before this. */this.stopped=this.stopping;this.stopping=false;}}
 queued(){return this.store.setting('personafy-waiting',[]);}
 takeOut(id){this.store.setSetting('personafy-waiting',this.queued().filter(code=>code!==id));}
 // Called every few seconds. Starts the saved line once nothing else is running.
 async sendWaiting(){
  if(this.running||this.isBusy()||!this.queued().length)return false;
  const ids=this.queued().slice(0,25);
  try{await this.sendSelected(ids);}
  catch(error){for(const code of ids){const row=this.rows().find(r=>r.code===code),video=this.store.get(code);if(video)this.save({attempts:0,files:[],caption:video.title,postedAt:null,...row,code,url:video.url,status:'Incomplete',manual:true,automaticRetryUsed:true,reason:handoffReason(error)});}}
  this.store.setSetting('personafy-waiting',this.queued().filter(code=>!ids.includes(code)));
  return true;
 }
 stop(){this.stopping=true;}
 // Saves the one-line progress message the dashboard shows above the hand-off list.
 say(message){this.store.setSetting('reference-handoff',{...this.settings(),message});}
 // Sends posts one at a time at a slow pace, and keeps count so the result can be reported.
 async runPosts(records,{label,manual=false,skip=()=>null,gapMs=HANDOFF_GAP_MS}){
  // Posts can join while this runs, so the total is counted again each time.
  const show=(code=null)=>{this.progress={tried,total:records.length,code,since:this.now()};};
  let total=records.length,tried=0,sent=0,empty=0,stopped=null,started=false;this.indexProblem=null;
  const halted=()=>manual?this.stopping:!this.active();
  for(const [index,record] of records.entries()){
   total=records.length;
   if(halted()){stopped='Stop was pressed, or the hand-off was turned off.';break;}
   const skipReason=skip(record);
   if(skipReason){this.save({...record,reason:skipReason});continue;}
   if(started){show();await this.wait(gapMs);if(halted()){stopped='Stop was pressed, or the hand-off was turned off.';break;}}
   started=true;this.say(label+' post '+(index+1)+' of '+total+'. '+(gapMs===HANDOFF_GAP_MS?'One post a minute':gapMs/1000+' seconds between posts')+'; no AI calls.');
   const current=()=>this.rows().find(row=>row.code===record.code);
   show(record.code);
   try{await this.attempt(record,{manual});}catch(error){tried++;if(error.safetyStop||error.handoffStop){stopped=current()?.reason||handoffReason(error);break;}throw error;}
   tried++;
   const status=current()?.status;
   if(status==='Done')sent++;
   empty=status==='Failed'?empty+1:0;
   if(empty>=MAX_EMPTY_IN_A_ROW&&index<total-1){stopped='Three posts in a row saved nothing, so the tool stopped to be careful. Check Instagram in the research browser.';break;}
  }
  return {total,tried,sent,stopped};
 }
 // The final line after a run: how many were sent, and why it stopped early if it did.
 report(label,{total,tried,sent,stopped,left=0,leftText=' more wait for the next Retry all.'}){
  // A master list that could not be updated is still said at the end (Codex review of ac10c5d): the posts are Done, but the list needs attention.
  const problem=this.indexProblem?' '+this.indexProblem:'';this.indexProblem=null;
  this.say((stopped?label+' stopped after '+tried+' of '+total+': '+stopped+' '+sent+' sent.':label+' finished: '+sent+' of '+total+' sent, '+(total-sent)+' not sent.')+(left>0?' '+left+leftText:'')+problem);
 }
 // Copies chosen posts into the same hand-off folder without turning on auto-sync.
 async sendSelected(ids){
  // More posts picked while a hand-picked send is running simply join the line.
  const joining=this.running&&this.line&&!this.stopping;
  if(!Array.isArray(ids)||!ids.length||ids.length>25)throw Error('Choose between 1 and 25 posts.');
  const unique=[...new Set(ids.filter(id=>typeof id==='string'&&POST_CODE.test(id)))];
  if(!unique.length)throw Error('Choose at least one post.');
  const videos=unique.map(id=>this.store.get(id)).filter(Boolean);
  if(!videos.length)throw Error('Those posts are no longer in the library.');
  // Count actual work before returning a banner. Existing handoffs need no new send.
  const complete=new Set(this.rows().filter(row=>row.status==='Done').map(row=>row.code));
  const pending=videos.filter(video=>!complete.has(video.id)&&!this.repairable.has(video.id));
  if(!pending.length)return {message:'The handoff already has '+(videos.length===1?'this post':'these posts')+'. No new transfer started.'};
  // The owner sends these again, so an earlier "Bring back" no longer counts.
  for(const video of pending)this.store.setSentChoice(video.id,null);
  const record=video=>{const existing=this.rows().find(row=>row.code===video.id);return {...(existing||{}),code:video.id,url:video.url,status:'Incomplete',automaticRetryUsed:true,manual:true,attempts:existing?.attempts||0,files:existing?.files||[],caption:video.result?.title||video.title,postedAt:existing?.postedAt||null};};
  const needed=video=>this.rows().find(row=>row.code===video.id)?.status!=='Done'&&!this.repairable.has(video.id);
  // A batch or another send is running: these wait in a saved line and start by themselves afterwards (sendWaiting).
  if(!joining&&(this.running||this.isBusy())){
   const later=videos.filter(needed).map(video=>video.id),count=later.length;
   if(!count)return {message:'Personafy already has '+(videos.length===1?'this post':'these posts')+'. Find '+(videos.length===1?'it':'them')+' under Sent posts.'};
   this.store.setSetting('personafy-waiting',[...new Set([...this.queued(),...later])]);
   return {message:count+' post'+(count===1?'':'s')+' will go to Personafy when the current work finishes. No AI calls.'};
  }
  if(joining){
   const added=videos.filter(video=>!this.sending.has(video.id)&&needed(video));
   for(const video of added){this.sending.add(video.id);const next=record(video);this.save({...next,reason:'Waiting for its turn.'});this.line.push(next);}
   return {message:'Added '+added.length+' post'+(added.length===1?'':'s')+' to the Personafy line. No AI calls.'};
  }
  // A new hand-picked send clears an earlier Stop press.
  this.sending=new Set(pending.map(video=>video.id));
  this.running=true;this.progress=null;this.stopping=false;
  // If the browser helpers are missing, say so now rather than queueing sends that cannot work.
  try{await this.browser?.requireCapture?.();}catch(error){this.running=false;throw error;}
  this.finished=(async()=>{
   try{
    if(await this.restoreMissing())await this.index();
    const queue=pending.filter(needed).map(record);
    if(!queue.length){this.say('Copies restored from disk. No new transfer was needed.');return;}
    // Mark every chosen post as waiting, so all of them show in the list straight away.
    for(const record of queue)this.save({...record,reason:'Waiting for its turn.'});
    this.line=queue;
    this.report('Send',await this.runPosts(queue,{label:'Sending',manual:true,gapMs:OLDER_GAP_MS}));
   }catch(error){this.say('Send stopped: '+handoffReason(error));}
   finally { this.running=false;this.line=null;this.sending=new Set(); }
  })();
  return {message:'Sending '+pending.length+' post'+(pending.length===1?'':'s')+' to Personafy, one at a time. No AI calls.'};
 }
 // "Send older references to Personafy": one press sends at most 30, one at a time, 20 seconds apart. The list is worked out again on every
 // press, so a run that was stopped, or cut off when the tool closed, carries on with the posts still left. No AI calls.
 async sendOlder(){
  if(this.running||this.isBusy())throw Error('Wait for the current work to finish.');
  const {count}=this.olderCount();
  if(!count)throw Error('No older reference posts are waiting.');
  this.running=true;this.progress=null;this.stopping=false;
  try{await this.browser?.requireCapture?.();}catch(error){this.running=false;throw error;}
  this.say('Checking what Personafy already has…');
  this.finished=(async()=>{
   // Personafy is checked again first, so a post it already has is never downloaded.
   await safeDirectory(this.root,{create:true});await this.adoptFromDisk();
   for(const row of this.rows())if(row.status==='Done'&&!await this.good(row,{probe:false}))this.save({...row,status:'Incomplete',complete:false,reason:MISSING_COPY});
   if(await this.restoreMissing())await this.index();
   await this.personafy();
   const records=new Map(this.rows().map(r=>[r.code,r]));
   const batch=this.olderPosts().slice(0,OLDER_LIMIT).map(post=>({attempts:0,files:[],caption:post.title,postedAt:null,...records.get(post.code),code:post.code,url:post.url,status:'Incomplete',automaticRetryUsed:true,manual:true}));
   const result=await this.runPosts(batch,{label:'Sending older',manual:true,gapMs:OLDER_GAP_MS});
   this.report('Send older references',{...result,left:this.olderPosts().length,leftText:' older posts still wait. Press the button again to carry on.'});
  })().catch(error=>this.say('Sending older references stopped: '+(error?.dependencyMissing?error.message:stopReason(error)))).finally(()=>{this.running=false;});
  const now=Math.min(count,OLDER_LIMIT);
  return {message:'Sending '+now+' of '+count+' older reference post'+(count===1?'':'s')+', '+OLDER_GAP_MS/1000+' seconds apart. No AI calls.'};
 }
 // Retry is something you press, so it also clears an earlier Stop.
 async retry(id){
  if(!this.settings().enabled)throw Error('Turn the hand-off on, then retry.');
  if(this.running||this.isBusy())throw Error('Wait for current work to finish, then retry.');
  this.running=true;this.progress=null;this.stopping=false;
  let rows;
  try{
   await this.browser?.requireCapture?.();
   for(const row of this.rows())if(row.status==='Done'&&!await this.good(row,{probe:false}))this.save({...row,status:'Incomplete',complete:false,reason:MISSING_COPY});
   if(await this.restoreMissing())await this.index();
   const handled=this.handledCodes();
   /* Least recently tried first, so with more than 30 waiting every post gets its turn (Codex audit, 20 Dec 2026). */const received=new Set(this.store.db.prepare('SELECT id FROM verified_personafy').all().map(r=>r.id));
   const waiting=this.rows().filter(r=>!received.has(r.code)&&(r.manual||!handled.has(r.code))&&!this.repairable.has(r.code)&&['Failed','Incomplete'].includes(r.status)&&(id==='all'||r.code===id)).sort((a,b)=>(Date.parse(a.lastAttempt)||0)-(Date.parse(b.lastAttempt)||0));rows=waiting.slice(0,30);var left=waiting.length-rows.length;
   if(!rows.length)throw Error('No failed or incomplete hand-offs are ready to retry.');
  }catch(error){this.running=false;throw error;}
  this.say('Retry is starting: '+rows.length+' post(s).'+(left>0?' '+left+' more wait for the next Retry all.':''));
  this.finished=(async()=>{
   // Posts you picked yourself are retried even if Personafy already has them. Only
   // automatic ones need Personafy's list, to avoid downloading a copy it already has.
   const known=rows.some(row=>!row.manual)?await this.personafy():new Set();
   const skip=row=>!row.manual&&known.has(row.code)?'Personafy already has this post, so it was not downloaded again.':null;
   this.report('Retry',{...await this.runPosts(rows.map(row=>({...row,automaticRetryUsed:true})),{label:'Retrying',skip}),left});
  })().catch(error=>this.say('Retry stopped: '+handoffReason(error))).finally(()=>{this.running=false;});
  return {message:'Retrying '+rows.length+' post(s), about one a minute. No AI calls.'+(left>0?' '+left+' more wait for the next Retry all.':'')};
 }
}
