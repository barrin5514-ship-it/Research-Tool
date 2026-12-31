import {spawn,execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdir,readFile,writeFile,open,unlink,lstat,readdir,stat} from 'node:fs/promises';
import {resolve,join,dirname} from 'node:path';
import {fileURLToPath} from 'node:url';
import {loadPersonafyModule,personafyMediaDir} from './personafy-capture.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {fileKind} from './reference-acquisition.mjs';
const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const run=promisify(execFile),MAX=80*1024*1024;
const problem=(code,message)=>Object.assign(new Error(message),{code,retryable:false});

// Every browser feature fails with the same clear message; status() shows it on the dashboard.
function unavailableBrowser(error){
  const refuse=async()=>{throw error;};
  return {
    status:async()=>({available:false,ownerConfirmed:false,windowOpen:false,ytDlpAvailable:false,error:error.message}),
    requireCapture:refuse,collectSaved:refuse,referenceMetadata:refuse,
    postPreview:refuse,captureReference:refuse,connect:refuse,confirm:refuse,acquire:refuse
  };
}

/** Reuse installed capture tooling read-only. Never acquire Personafy's session. */
export async function createBrowserFallback({readPost,fetchFile,capture,profileProcesses,browserPath,launch,ytDlp,runner=run,now=Date.now,wait=delay,captureDir=personafyMediaDir(),dataRoot=join(ROOT,'.research-data','browser-profiles')}={}){
  const relative=resolve(dataRoot).slice(ROOT.length);
  if(!resolve(dataRoot).startsWith(ROOT+'\\')&&!resolve(dataRoot).startsWith(ROOT+'/'))throw problem('UNSAFE_PROFILE','Browser profiles must stay inside Research Agent.');
  let cursor=ROOT;
  for(const segment of relative.split(/[\\/]/).filter(Boolean)){
    cursor=join(cursor,segment);await mkdir(cursor).catch(e=>{if(e.code!=='EEXIST')throw e;});
    if((await lstat(cursor)).isSymbolicLink())throw problem('UNSAFE_PROFILE','Browser profile junctions are refused.');
  }
  const profile=join(dataRoot,'instagram'),metaFile=join(dataRoot,'instagram-state.json'),lockFile=join(dataRoot,'capture.lock');
  await mkdir(profile,{recursive:true});
  if((await lstat(profile)).isSymbolicLink())throw problem('UNSAFE_PROFILE','Browser profile junctions are refused.');
  // Tests that bring their own stand-in browser never reach the real post reader below.
  const realBrowser=!capture;
  // Load Personafy's helpers. If that fails, return a stand-in that explains the problem
  // instead of letting the whole dashboard crash at start-up.
  const personafy=file=>loadPersonafyModule(file,{dir:captureDir});
  try{
    if(!capture){
      const mod=await personafy('browser-capture.ts');
      const env={ProgramFiles:process.env.ProgramFiles,'ProgramFiles(x86)':process.env['ProgramFiles(x86)'],LOCALAPPDATA:process.env.LOCALAPPDATA};
      browserPath=mod.findSignInBrowser(env);
      capture=browserPath?{capture(url,options){return new mod.ChromeCapturer({browserPath,extraArgs:[`--disk-cache-dir=${options.cacheDir}`,'--disk-cache-size=1','--media-cache-size=1']}).capture(url,options);}}:undefined;
    }
    profileProcesses??=(await personafy('devtools-browser.ts')).profileProcesses;
  }catch(error){
    if(!error.dependencyMissing)throw error;
    return unavailableBrowser(error);
  }
  // Used by the saved-page reader each time it opens the signed-in browser.
  const devtools=async()=>(await personafy('devtools-browser.ts')).startDevtoolsBrowser;
  // Reads a post page in the signed-in browser, and downloads a file address it lists. Both are the ones the reference hand-off uses.
  if(realBrowser)readPost??=async url=>{const {readSavedPage}=await import('./saved-page.mjs');return readSavedPage({browserPath,profile,postUrl:url,captureThumbnail:'optional',startBrowser:await devtools()});};
  fetchFile??=async url=>(await personafy('public-fetch.ts')).publicFetch(url,{maxBytes:MAX,timeoutMs:60_000,headers:{accept:'video/*,application/octet-stream'}});
  launch??=async()=>{const child=spawn(browserPath,[`--user-data-dir=${profile}`,'--no-first-run','--no-default-browser-check','--disable-sync','--new-window','https://www.instagram.com/accounts/login/'],{shell:false,windowsHide:false,detached:true,stdio:'ignore'});await new Promise((ok,no)=>{child.once('spawn',ok);child.once('error',no);});child.unref();};
  if(ytDlp===undefined){ytDlp=process.env.RESEARCH_YTDLP_PATH||null;if(!ytDlp)try{ytDlp=(await run('where.exe',['yt-dlp'],{windowsHide:true})).stdout.trim().split(/\r?\n/)[0]||null;}catch{}}
  const readMeta=async()=>{try{return JSON.parse(await readFile(metaFile,'utf8'));}catch{return {};}};
  const save=async value=>writeFile(metaFile,JSON.stringify(value));
  const windowOpen=async()=>Boolean((await profileProcesses(profile)).all.length);
  // Give the owner a short chance to close the sign-in window before giving up.
  async function waitForClosed(){for(let attempt=0;attempt<8;attempt++){if(!await windowOpen())return;await wait(2500);}throw problem('BROWSER_BUSY','Close the Research Agent sign-in browser, then retry.');}
  // The process scan costs ~1.8s on Windows. The dashboard polls state every few
  // seconds, so reuse a recent answer and invalidate it after connect/confirm.
  let cachedStatus=null;
  let pendingStatus=null;
  async function statusSnapshot(){
    if(cachedStatus&&now()-cachedStatus.at<300000)return cachedStatus.value;
    if(pendingStatus)return pendingStatus;
    pendingStatus=(async()=>{
      const value={available:Boolean(capture),ownerConfirmed:Boolean((await readMeta()).ownerConfirmed),windowOpen:await windowOpen(),ytDlpAvailable:Boolean(ytDlp)};
      cachedStatus={at:now(),value};
      return value;
    })();
    try{return await pendingStatus;}finally{pendingStatus=null;}
  }
  async function locked(fn){
    let lock;
    // Wait briefly for another browser job, and remove a lock left by a dead process.
    for(let attempt=0;attempt<12;attempt++){
      try{lock=await open(lockFile,'wx');break;}catch(e){
        if(e.code!=='EEXIST')throw e;
        const pid=Number(await readFile(lockFile,'utf8'));
        let alive=false;try{process.kill(pid,0);alive=Number.isInteger(pid)&&pid>0;}catch(err){alive=Number.isInteger(pid)&&pid>0&&err.code!=='ESRCH';}
        if(!alive){await unlink(lockFile).catch(()=>{});continue;}
        if(attempt===11)throw problem('BROWSER_BUSY','Research Agent browser is busy. Close its sign-in window before processing.');
        await wait(2500);
      }
    }
    if(!lock)throw problem('BROWSER_BUSY','Research Agent browser is busy. Close its sign-in window before processing.');
    await lock.writeFile(String(process.pid));try{return await fn();}finally{await lock.close();await unlink(lockFile);}
  }
  return {
    // Lets callers check up front that the browser features can work.
    async requireCapture(){await devtools();},
    // Only open an Instagram profile when the post itself supplied the owner.
    async creatorStatus(owner){
      if(!/^[a-zA-Z0-9._]{1,30}$/.test(owner)||['.','..'].includes(owner))return 'unknown';
      return locked(async()=>{
        if(!browserPath||!(await readMeta()).ownerConfirmed)return 'unknown';
        await waitForClosed();
        const {readSavedPage}=await import('./saved-page.mjs');
        return readSavedPage({browserPath,profile,creator:owner,startBrowser:await devtools()});
      });
    },
    // A cover repair uses the same signed-in session and lock as a normal Saved check.
    async collectSaved({known,active,collection,limit=30,skip,previews}){return locked(async()=>{if(!browserPath||!(await readMeta()).ownerConfirmed)throw Error("Close the Research Agent sign-in browser and confirm sign-in first.");await waitForClosed();const {readSavedPage}=await import("./saved-page.mjs");const startDevtoolsBrowser=await devtools();return readSavedPage({browserPath,profile,known,active,collection,limit,skip,previews,startBrowser:startDevtoolsBrowser});});},
    // A verification can also keep the post’s own picture during the same visit.
    async referenceMetadata(url,{keepCover=false}={}){return locked(async()=>{const source=new URL(url);if(source.protocol!=='https:'||source.username||source.password||source.port||!['instagram.com','www.instagram.com'].includes(source.hostname)||!/^\/(?:p|reels?)\/[A-Za-z0-9_-]+\/?$/.test(source.pathname))throw Error('Only Instagram post links are supported.');if(!browserPath||!(await readMeta()).ownerConfirmed)throw Error('The Research Agent sign-in browser must be connected and closed.');await waitForClosed();const {readSavedPage}=await import('./saved-page.mjs');const startDevtoolsBrowser=await devtools();return readSavedPage({browserPath,profile,postUrl:source.href,captureThumbnail:keepCover?'cover-only':false,startBrowser:startDevtoolsBrowser});});},
    // Reads a post page and returns a small screenshot for its thumbnail. No AI call.
    async postPreview(url){return locked(async()=>{const source=new URL(url);if(source.protocol!=='https:'||source.username||source.password||source.port||!['instagram.com','www.instagram.com'].includes(source.hostname)||!/^\/(?:p|reels?)\/[A-Za-z0-9_-]+\/?$/.test(source.pathname))throw Error('Only Instagram post links are supported.');if(!browserPath||!(await readMeta()).ownerConfirmed)throw Error('The Research Agent sign-in browser must be connected and closed.');await waitForClosed();const {readSavedPage}=await import('./saved-page.mjs');const startDevtoolsBrowser=await devtools();return readSavedPage({browserPath,profile,postUrl:source.href,captureThumbnail:true,startBrowser:startDevtoolsBrowser});});},
    async captureReference(url){return locked(async()=>{if(!capture||!(await readMeta()).ownerConfirmed)throw Error('The Research Agent sign-in browser must be connected and closed.');await waitForClosed();const {readSavedPage}=await import('./saved-page.mjs');const startDevtoolsBrowser=await devtools();return readSavedPage({browserPath,profile,postUrl:url,captureVideo:true,startBrowser:startDevtoolsBrowser});});},
    async status(){return statusSnapshot();},
    async connect(){cachedStatus=null;return locked(async()=>{if(!capture||!browserPath)throw problem('BROWSER_UNAVAILABLE','No supported installed browser was found.');if(!await windowOpen())await launch();return {message:'Sign into Instagram yourself in the Research Agent browser. Close that window, then click “I signed in and closed the browser”.'};});},
    async confirm(){cachedStatus=null;return locked(async()=>{if(await windowOpen())throw problem('BROWSER_BUSY','Close the Research Agent sign-in browser first.');await save({...await readMeta(),ownerConfirmed:true});return {message:'Your confirmation was saved. Session access will be tested during capture.'};});},
    // rest: waits until Instagram may be asked again. timed: records how long a step took. Both come from the video queue.
    async acquire({job,attemptPath,inputPath,signal,slides=false,rest=async()=>{},timed=(name,fn)=>fn()}){return locked(async()=>{
      const source=new URL(job.url??job.sourceUrl);
      if(source.protocol!=='https:'||!['www.instagram.com','instagram.com'].includes(source.hostname)||source.port||source.username||source.password||!/^\/(p|reels?|tv)\/[A-Za-z0-9_-]+\/?$/.test(source.pathname))throw problem('INVALID_SOURCE','Only individual Instagram videos are supported.');
      source.search='';source.hash='';
      await waitForClosed();
      let meta=await readMeta();const gap=20_000-(now()-(meta.lastAttempt||0));if(gap>0)await wait(gap,undefined,{signal});
      const day=new Date(now()).toISOString().slice(0,10),count=meta.day===day?(meta.count||0):0;
      if(count>=40)throw problem('CAPTURE_DAILY_LIMIT','Daily capture limit reached; try tomorrow.');
      await save({...meta,day,count:count+1,lastAttempt:now()});
      if(ytDlp){
        try{
          await runner(ytDlp,['--ignore-config','--no-cache-dir','--no-playlist','--no-warnings','--no-part','--no-mtime','--max-filesize',String(MAX),'-f','bv*+ba/b','--merge-output-format','mp4','-o',join(attemptPath,'download.%(ext)s'),'--',source.href],{cwd:attemptPath,windowsHide:true,shell:false,timeout:60_000,maxBuffer:65536,signal});
          const files=(await readdir(attemptPath)).filter(x=>/^download\.(mp4|webm|mkv)$/.test(x));
          if(files.length===1){const file=join(attemptPath,files[0]);const size=(await stat(file)).size;if(size>0&&size<=MAX){await writeFile(inputPath,await readFile(file),{flag:'wx'});return {bytes:size,method:'yt-dlp'};}}
        }catch{signal?.throwIfAborted();}
      }
      // Instagram shows its videos only to a signed-in browser now (25 Dec 2026), so ask the signed-in page which file belongs to this post.
      if(readPost&&meta.ownerConfirmed){
        const warned=()=>problem('INSTAGRAM_LOGIN_REQUIRED','Instagram asked for a sign-in or security check. Check the Research Agent browser before trying again.');
        let items=[],page=null;
        if(ytDlp)await rest();
        try{page=await timed('pageRead',()=>readPost(source.href));items=page?.itemList?.items||[];}
        catch(error){signal?.throwIfAborted();if(error?.safetyStop)throw warned();if(error?.code==='POST_UNAVAILABLE')throw problem('POST_UNAVAILABLE',error.message);}
        signal?.throwIfAborted();
        // slides: the caller can take a whole slideshow, so the page that was just read is handed over.
        if(slides&&items.length&&(items.length>1||items[0].kind!=='video'))throw Object.assign(problem('SLIDESHOW','This post has more than one picture or video.'),{page});
        const video=items.find(item=>item.kind==='video');
        if(items.length&&!video)throw problem('NO_VIDEO','This post has pictures only, so there is no video to analyze.');
        if(video?.url){
          let file=null;
          try{file=await fetchFile(video.url);}catch{signal?.throwIfAborted();}
          if([401,403,429].includes(file?.status))throw warned();
          // Kept only if it really is a video, complete and within the size limit. Otherwise the older ways below are tried.
          const whole=!(Number(file?.headers?.['content-length'])>file?.bytes?.length);
          if(file?.status===200&&whole&&file.bytes?.length<=MAX&&fileKind(file.bytes)==='video'){
            await writeFile(inputPath,file.bytes,{flag:'wx'});
            /* The page is already read, so its caption and cover are passed on instead of opening the page a second time. */return {bytes:file.bytes.length,method:'instagram_post_file',...(page.caption!==undefined?{page}:{})};
          }
        }
      }
      if(!capture)throw problem('BROWSER_UNAVAILABLE','Cobalt failed and no supported browser is installed.');
      const anonymous=join(attemptPath,'anonymous-browser');await mkdir(anonymous);
      if(ytDlp||readPost&&meta.ownerConfirmed)await rest();
      let media,method='browser_recording';
      try{media=await capture.capture(source.href,{want:'video',maxRecordMs:90_000,signal,cacheDir:join(attemptPath,'playback-cache'),profileDir:anonymous});}
      catch(error){
        signal?.throwIfAborted();
        if(!error.signInWall)throw problem('BROWSER_CAPTURE_FAILED','Anonymous browser capture could not access a playable video. No security checks were bypassed.');
        if(!meta.ownerConfirmed)throw problem('INSTAGRAM_LOGIN_REQUIRED','Connect Instagram using the dashboard, sign in manually, and close its browser.');
        method='browser_recording_signed_in';await rest();
        try{media=await capture.capture(source.href,{want:'video',maxRecordMs:90_000,signal,cacheDir:join(attemptPath,'playback-cache'),profileDir:profile});}
        catch{signal?.throwIfAborted();throw problem('SIGNED_IN_CAPTURE_FAILED','The Research Agent sign-in could not access this video. Reconnect Instagram or inspect the post manually.');}
      }
      signal?.throwIfAborted();
      if(media.kind!=='video'||media.partial||!media.bytes?.length||media.bytes.length>MAX)throw problem('CAPTURE_INCOMPLETE','Capture did not return a complete video within the size/time limits.');
      await writeFile(inputPath,media.bytes,{flag:'wx'});
      return {bytes:media.bytes.length,method};
    });}
  };
}

