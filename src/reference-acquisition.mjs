import {writeFile} from 'node:fs/promises';import {join} from 'node:path';import {loadPersonafyModule} from './personafy-capture.mjs';import {normalizePastedPostUrl} from './importer.mjs';
const MAX=80*1024*1024;
// A real warning. "signal" says in plain words what set it off.
const stop=signal=>Object.assign(Error('Instagram requires a login, warning or rate-limit check. Hand-off is off.'),{safetyStop:true,signal});
async function bounded(response,limit){if(!response.ok){if([401,403,429].includes(response.status))throw stop('a download was refused (401, 403 or 429)');throw Error('The download was refused.');}if(Number(response.headers.get('content-length'))>limit)throw Error('The media exceeds the size limit.');const chunks=[];let size=0;for await(const chunk of response.body){size+=chunk.length;if(size>limit)throw Error('The media exceeds the size limit.');chunks.push(chunk);}if(!size)throw Error('The download was empty.');return Buffer.concat(chunks);}
// "pause" waits before this post's page is opened again, so page loads are not back to back.
export async function acquireReference(job,{directory,browser,fetcher=fetch,publicFetcher,active=()=>true,pause=async()=>{}}={}){const source=normalizePastedPostUrl(job.url);source.url='https://www.instagram.com'+new URL(job.url).pathname.replace(/\/?$/,'/');let meta;try{meta=await browser.referenceMetadata(source.url);}catch(error){/* A missing Personafy file is not an Instagram warning: pass it on unchanged. */if(error?.dependencyMissing)throw error;
 const detail=String(error?.message||'');
 // 1. A warning the page reader really saw.
 if(error?.safetyStop)throw stop(error.signal);
 // 2. The tool's own browser was not ready. Instagram said nothing.
 if(error?.code==='BROWSER_BUSY'||/busy|window|lock|sign-in browser|connected and closed|confirm sign-in/i.test(detail))throw Object.assign(Error(detail||'The Research Agent browser is busy.'),{handoffStop:true});
 // 3. Wording that suggests a login or limit is still treated as a warning, to be careful.
 if(/log ?in|sign[- ]?in|captcha|challenge|checkpoint|security|rate.?limit|too many requests/i.test(detail))throw stop('a login or limit message');
 // 4. Anything else is an ordinary page problem for this one post.
 throw Error('Instagram did not load the post page: '+(detail||'no reason was given'));}if(!active())throw Error('Hand-off was turned off.');publicFetcher??=(await loadPersonafyModule('public-fetch.ts')).publicFetch;const files=[];let expected=null,complete=false,method='cobalt',reason=null;
 const remote=async(url,path,limit=MAX)=>{const result=await publicFetcher(url,{maxBytes:limit,timeoutMs:90000,headers:{accept:'image/*,video/*,application/octet-stream'}});if([401,403,429].includes(result.status))throw stop('a media server refused the download (401, 403 or 429)');if(Number(result.headers?.['content-length'])>result.bytes?.length)throw Error('The media download was incomplete.');if(result.status!==200||!result.bytes?.length)throw Error('The public media download was refused.');await writeFile(path,result.bytes,{flag:'wx'});};
 try{const response=await fetcher('http://127.0.0.1:9100/',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({url:source.url,downloadMode:'auto',videoQuality:'1080',filenameStyle:'basic',alwaysProxy:false})});const payload=JSON.parse((await bounded(response,65536)).toString('utf8'));if(payload.status==='error'){if(/rate|login|challenge|captcha|forbidden/i.test(payload.error?.code||''))throw stop('the Cobalt downloader reported a login or rate limit');throw Error('Cobalt could not download this post.');}const items=payload.status==='picker'?payload.picker:typeof payload.url==='string'?[{url:payload.url}]:[];if(!Array.isArray(items)||!items.length||items.length>20)throw Error('Cobalt did not supply a supported complete media list.');expected=Math.max(items.length,meta.mediaCount||0);for(let i=0;i<items.length;i++){if(!active())throw Error('Hand-off was turned off.');const item=items[i],path=join(directory,'pending-'+i+'.source');try{const url=new URL(item.url);if(url.origin==='http://127.0.0.1:9100'){if(url.username||url.password||!/^\/tunnel(?:\/|$)/.test(url.pathname))throw Error('The local media address was unsafe.');await writeFile(path,await bounded(await fetcher(url.href,{redirect:'error',signal:AbortSignal.timeout(90000)}),MAX),{flag:'wx'});}else{if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443')throw Error('The public media address was unsafe.');await remote(url.href,path,item.type==='photo'?15*1024*1024:MAX);}files.push({path,position:i+1,full:true});}catch(error){if(error.safetyStop)throw error;reason='One or more media items could not be downloaded.';}}
 complete=files.length===expected;return {files,expected,complete,method,meta,reason};
 }catch(error){if(error.safetyStop)throw error;if(files.length)return {files,expected,complete:false,method,meta,reason:'Only part of the post was downloaded.'};}
 if(!active())throw Error('Hand-off was turned off.');if(!meta.hasVideo){
   // Photos and carousels are saved as the post's own image files, not as video recordings.
   try{
     await pause();if(!active())throw Error('Hand-off was turned off.');
     const captured=await browser.capturePostImages(source.url);
     expected=Math.max(Number(captured.mediaCount)||0,captured.images.length);
     const images=[];
     for(let index=0;index<captured.images.length;index++){
       if(!active())throw Error('Hand-off was turned off.');
       const image=captured.images[index],path=join(directory,'image-'+(index+1)+'.source');
       await writeFile(path,image.bytes,{flag:'wx'});
       images.push({path,position:index+1,full:true});
     }
     files.push(...images);
     complete=Boolean(expected&&files.length===expected);
     return {files,expected,complete,method:'signed_in_post_images',meta,reason:complete?null:'The full number of post images could not be confirmed.'};
   }catch(error){if(error.safetyStop||error.handoffStop||error.code==='BROWSER_BUSY')throw error;return {files,expected:meta.mediaCount||null,complete:false,method:'photo_images',meta,reason:'Instagram did not expose the full image files for this photo post.'};}
  }
 if(!meta.hasVideo&&meta.imageUrls?.length){expected=meta.mediaCount||null;method='signed_in_page_images';for(let i=0;i<Math.min(20,meta.imageUrls.length);i++){if(!active())break;const path=join(directory,'browser-'+i+'.source');try{await remote(meta.imageUrls[i],path,15*1024*1024);files.push({path,position:i+1,full:true});}catch(error){if(error.safetyStop)throw error;reason='One or more page images could not be downloaded.';}}return {files,expected,complete:Boolean(expected&&files.length===expected),method,meta,reason:reason||(!expected?'The full number of images could not be confirmed.':null)};}
 try{
   await pause();if(!active())throw Error('Hand-off was turned off.');
   const media=await browser.captureReference(source.url);if(!media.bytes?.length||media.bytes.length>MAX)throw Error('The browser returned no usable media.');const path=join(directory,'browser-capture.source');await writeFile(path,media.bytes,{flag:'wx'});const full=media.kind==='video'&&!media.partial&&Number.isFinite(media.expectedMs)&&media.expectedMs>0&&Math.abs((media.durationMs||0)-media.expectedMs)<=Math.max(100,media.expectedMs*.02)&&meta.mediaCount===1;return {files:[{path,position:1,full}],expected:meta.mediaCount||1,complete:full,method:'signed_in_browser_capture',meta,expectedMs:media.expectedMs,reason:full?null:media.kind==='image'?'The browser supplied a preview, not a confirmed full image.':'The full video length or carousel could not be confirmed.'};
  }catch(error){
   // A busy browser is our own problem, so pass it on unchanged.
   if(error.safetyStop||error.handoffStop||error.code==='BROWSER_BUSY')throw error;
   // Some photo pages expose a feed video, so the recording path can fail even though the post images are available.
   try{
     await pause();if(!active())throw Error('Hand-off was turned off.');
     const captured=await browser.capturePostImages(source.url);
     expected=Math.max(Number(captured.mediaCount)||0,captured.images.length);
     const images=[];
     for(let index=0;index<captured.images.length;index++){
       if(!active())throw Error('Hand-off was turned off.');
       const image=captured.images[index],path=join(directory,'fallback-image-'+(index+1)+'.source');
       await writeFile(path,image.bytes,{flag:'wx'});
       images.push({path,position:index+1,full:true});
     }
     if(images.length){files.push(...images);complete=Boolean(expected&&files.length===expected);return {files,expected,complete,method:'signed_in_post_images',meta,reason:complete?null:'The full number of post images could not be confirmed.'};}
   }catch(fallback){if(fallback.safetyStop||fallback.handoffStop)throw fallback;}
   throw error;
  }}
