import {writeFile} from 'node:fs/promises';import {join} from 'node:path';import {loadPersonafyModule} from './personafy-capture.mjs';import {normalizePastedPostUrl} from './importer.mjs';
const MAX=80*1024*1024,PICTURE_MAX=15*1024*1024;
const NO_COUNT='Instagram did not say how many items this post has, so nothing could be confirmed.';
// Tells a picture from a video by the first bytes of the file, not by its name or label.
export function fileKind(bytes){
 if(!bytes||bytes.length<12)return null;
 const head=Buffer.from(bytes.subarray(0,12)),text=head.toString('latin1');
 if(head[0]===0xff&&head[1]===0xd8&&head[2]===0xff)return 'image'; // JPEG
 if(text.startsWith('\x89PNG')||text.startsWith('GIF8')||text.startsWith('BM'))return 'image';
 if(text.startsWith('RIFF')&&text.slice(8)==='WEBP')return 'image';
 // MP4-style files: a few brands are really still pictures (AVIF, HEIC).
 if(text.slice(4,8)==='ftyp')return /^(avif|avis|heic|heix|mif1|msf1)$/.test(text.slice(8))?'image':'video';
 if(head[0]===0x1a&&head[1]===0x45&&head[2]===0xdf&&head[3]===0xa3)return 'video'; // WebM
 return null;
}
// Plain words for a file that is not the kind Instagram lists.
const wrongKind=(item,got)=>item.kind==='video'
 ?'Item '+item.position+' is a video on Instagram, but '+(got==='image'?'a still picture':'something else')+' came back, so it was not saved.'
 :'Item '+item.position+' is a picture on Instagram, but a different kind of file came back, so it was not saved.';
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
 throw Error('Instagram did not load the post page: '+(detail||'no reason was given'));}
 if(!active())throw Error('Hand-off was turned off.');

 // 1. How many items there are, and what kind, comes only from Instagram's own list.
 // The number of files we happen to collect is never used as the expected total.
 const list=meta?.itemList;
 if(!list?.items?.length)return {files:[],expected:null,complete:false,method:'instagram_item_list',meta,reason:NO_COUNT};
 const expected=list.items.length;
 const kinds=Object.fromEntries(list.items.map(item=>[item.position,item.kind]));
 const answer=(files,method,extra={})=>({files,expected,kinds,complete:files.length===expected,method,meta,reason:null,...extra});
 const stillOn=()=>{if(!active())throw Error('Hand-off was turned off.');};
 publicFetcher??=(await loadPersonafyModule('public-fetch.ts')).publicFetch;
 const download=async(url,limit)=>{const result=await publicFetcher(url,{maxBytes:limit,timeoutMs:90000,headers:{accept:'image/*,video/*,application/octet-stream'}});/* "Too many requests" is a warning. A plain refusal (401, 403) is usually one old or private file, so only this post fails. */if(result.status===429)throw stop('a media server said there were too many requests (429)');if(Number(result.headers?.['content-length'])>result.bytes?.length)throw Error('The media download was incomplete.');if(result.status!==200||!result.bytes?.length)throw Error('The public media download was refused.');return result.bytes;};

 // 2. Download exactly the files Instagram lists for this post. Pictures belonging to
 // other posts are never looked at, because nothing is collected from the page itself.
 const own=[],problems=[];
 for(const item of list.items){
  stillOn();
  const name=item.kind==='video'?'video':'picture';
  if(!item.url){problems.push('Instagram gave no file address for the '+name+' (item '+item.position+').');continue;}
  try{
   const bytes=await download(item.url,item.kind==='video'?MAX:PICTURE_MAX);
   // A video's cover picture must never stand in for the video.
   if(fileKind(bytes)!==item.kind){problems.push(wrongKind(item,fileKind(bytes)));continue;}
   const path=join(directory,'own-'+item.position+'.source');
   await writeFile(path,bytes,{flag:'wx'});
   own.push({path,position:item.position,full:true});
  }catch(error){if(error.safetyStop)throw error;problems.push('The '+name+' (item '+item.position+') could not be downloaded.');}
 }
 if(own.length===expected)return answer(own,'instagram_post_files');

 // 3. Cobalt on this computer, if it is running. Its answer is used only when the
 // number of items and the kind of every file match Instagram's list.
 stillOn();
 try{
  const response=await fetcher('http://127.0.0.1:9100/',{method:'POST',redirect:'error',signal:AbortSignal.timeout(30000),headers:{'content-type':'application/json',accept:'application/json'},body:JSON.stringify({url:source.url,downloadMode:'auto',videoQuality:'1080',filenameStyle:'basic',alwaysProxy:false})});
  const payload=JSON.parse((await bounded(response,65536)).toString('utf8'));
  /* Cobalt never uses the owner's sign-in, so its refusals say nothing about the account: this post fails and the next one is tried. */if(payload.status==='error')throw Error('Cobalt could not download this post.');
  const items=payload.status==='picker'?payload.picker:typeof payload.url==='string'?[{url:payload.url}]:[];
  if(!Array.isArray(items)||items.length!==expected){problems.push('Cobalt returned '+(items?.length||0)+' item(s), but Instagram says this post has '+expected+'.');}
  else{
   const files=[];
   for(const [index,item] of items.entries()){
    stillOn();
    const wanted=list.items[index],url=new URL(item.url);let bytes;
    if(url.origin==='http://127.0.0.1:9100'){if(url.username||url.password||!/^\/tunnel(?:\/|$)/.test(url.pathname))throw Error('The local media address was unsafe.');bytes=await bounded(await fetcher(url.href,{redirect:'error',signal:AbortSignal.timeout(90000)}),MAX);}
    else{if(url.protocol!=='https:'||url.username||url.password||url.port&&url.port!=='443')throw Error('The public media address was unsafe.');bytes=await download(url.href,wanted.kind==='video'?MAX:PICTURE_MAX);}
    if(fileKind(bytes)!==wanted.kind){problems.push(wrongKind(wanted,fileKind(bytes)));break;}
    const path=join(directory,'cobalt-'+wanted.position+'.source');
    await writeFile(path,bytes,{flag:'wx'});
    files.push({path,position:wanted.position,full:true});
   }
   if(files.length===expected)return answer(files,'cobalt');
  }
 }catch(error){if(error.safetyStop)throw error;}

 // 4. A screen recording can only stand for a post that is one single video.
 if(expected===1&&list.items[0].kind==='video'){
  try{
   await pause();stillOn();
   const media=await browser.captureReference(source.url);
   if(media.kind!=='video'||!media.bytes?.length||media.bytes.length>MAX||fileKind(media.bytes)!=='video')problems.push('The recording did not produce a video, so nothing was saved from it.');
   else{
    const path=join(directory,'browser-capture.source');await writeFile(path,media.bytes,{flag:'wx'});
    const full=!media.partial&&Number.isFinite(media.expectedMs)&&media.expectedMs>0&&Math.abs((media.durationMs||0)-media.expectedMs)<=Math.max(100,media.expectedMs*.02);
    return answer([{path,position:1,full}],'signed_in_browser_capture',{complete:full,expectedMs:media.expectedMs,reason:full?null:'The full video length could not be confirmed.'});
   }
  }catch(error){
   // A warning, a busy browser or a missing helper is not a problem with this post.
   if(error.safetyStop||error.handoffStop||error.dependencyMissing||error.code==='BROWSER_BUSY'||/sign-in browser|browser is busy/i.test(error.message||''))throw error;
   problems.push('The video could not be recorded.');
  }
 }
 // Not complete. Keep only files that are listed for this post, and say what is missing.
 return answer(own,'instagram_post_files',{complete:false,reason:'Saved '+own.length+' of '+expected+' item'+(expected===1?'':'s')+'. '+[...new Set(problems)].slice(0,2).join(' ')});
}
