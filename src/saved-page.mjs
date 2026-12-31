import {referenceRecorderScript} from './reference-recorder.mjs';
import {setTimeout as delay} from 'node:timers/promises';
import {collectSaved,syncWarning,accessSignal} from './saved-sync.mjs';
import {postItemList,POST_ANSWER,onInstagramMediaServer} from './instagram-post-data.mjs';
// Report only what the page showed, without storing account names, URLs or page text.
export function missingPreviewReason(snapshot,redirect=false){
 const text=String(snapshot?.text||'');
 if(/(?:this )?account is private|follow .* to see (?:their|his|her) (?:photos|posts)/i.test(text))return 'Instagram shows a private account.';
 if(/page (?:isn.t|is not) available|link you followed may be broken|content (?:isn.t|is not) available|post (?:isn.t|is not) available|page not found/i.test(text))return 'Instagram shows an unavailable page. Removal is unconfirmed.';
 if(redirect)return 'Instagram redirected this link. The post may be private or removed.';
 return 'No thumbnail area was visible on the post page.';
}
// At most this many collections are opened in one sync, to keep Instagram page loads low.
export const COLLECTION_LIMIT=20;
// Lists the named collection tiles on the Saved page ("All posts" and "Audio" are not collections).
const COLLECTION_TILES=`Array.from(document.querySelectorAll('a[href]')).map(a=>{try{const u=new URL(a.href);const m=u.origin===location.origin&&u.pathname.match(/^\\/[^/]+\\/saved\\/([^/]+)(?:\\/[^/]+)?\\/?$/);if(!m||m[1]==='all-posts'||m[1]==='audio')return null;const name=((a.innerText||'').split('\\n')[0].trim()||(a.getAttribute?.('aria-label')||'').trim()).replace(/\\s+/g,' ').slice(0,300);return {url:u.href,name};}catch{return null;}}).filter(Boolean)`;
/** Read-only Saved grid: never opens a post, clicks controls, downloads or extracts credentials. */
export async function readSavedPage({browserPath,profile,known,active,startBrowser,wait=delay,collection,limit=30,skip,previews,creator,postUrl,captureVideo=false,captureThumbnail=false}){
 // A /reel/ link opens Instagram's reels viewer, which has no item list for the post. The same post's /p/ page does (25 Dec 2026).
 if(postUrl&&!captureVideo)postUrl=postUrl.replace(/(instagram\.com)\/reels?\//,'$1/p/');
 const browser=await startBrowser({browserPath,profileDir:profile,args:[`--user-data-dir=${profile}`,'--headless=new','--no-first-run','--no-default-browser-check','--disable-sync','--autoplay-policy=user-gesture-required','about:blank']});
 let remove=()=>{};try{let blocked=false;const cdp=browser.cdp;const {targetId}=await cdp.send('Target.createTarget',{url:'about:blank'});const {sessionId}=await cdp.send('Target.attachToTarget',{targetId,flatten:true});const page=(method,params={})=>Promise.race([cdp.send(method,params,sessionId),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('Saved page timed out.')),15000);timer.unref();})]);const evalPage=async expression=>{const r=await page('Runtime.evaluate',{expression,returnByValue:true});if(r.exceptionDetails)throw Error('Saved page could not be read.');return r.result?.value;};
 await page('Page.enable');await page('Network.enable');await page('Browser.setDownloadBehavior',{behavior:'deny'});remove=cdp.on(e=>{if(e.sessionId===sessionId&&e.method==='Network.responseReceived'&&[401,403,429].includes(e.params.response.status)&&/^https:\/\/(?:[^/]+\.)?instagram\.com\//.test(e.params.response.url)){blocked=true;if(captureVideo)cdp.send('Runtime.evaluate',{expression:"window.dispatchEvent(new Event('research-handoff-stop'))"},sessionId).catch(()=>{});}});
 // A creator lookup uses the same sign-in checks as post visits.
 const profileUrl=creator?'https://www.instagram.com/'+encodeURIComponent(creator)+'/':'';
 await page('Page.navigate',{url:postUrl||profileUrl||'https://www.instagram.com/'});await wait(4500);let warning=await evalPage(`({path:location.pathname,text:document.body?.innerText||'',signedIn:!!document.querySelector('a[href="/direct/inbox/"]'),article:!!document.querySelector('main article'),password:!!document.querySelector('input[type=password]'),captcha:!!document.querySelector('iframe[src*=captcha]'),alert:!!document.querySelector('[role=alert]')?.textContent?.trim(),dialog:!!document.querySelector('[role=dialog]')?.textContent?.trim()})`);if(syncWarning({...warning,blocked}))throw Object.assign(Error('Instagram access check.'),{safetyStop:true,signal:accessSignal({...warning,blocked})});
 if(creator){
   if(!warning.signedIn||warning.path!=='/'+creator+'/')return 'unknown';
   return /^this account is private[.!]?$/im.test(warning.text)?'private':'unknown';
 }
 // Redirects can land on a profile. Never save that profile as the requested post.
 const askedFor=postUrl&&new URL(postUrl).pathname.split('/').filter(Boolean).pop();
 if(askedFor&&typeof warning?.path==='string'&&!warning.path.split('/').includes(askedFor))throw Object.assign(Error(missingPreviewReason(warning,true)),{code:'POST_UNAVAILABLE',redirected:true});
 // Require an explicit signed-in notice on the requested post, never a redirect.
 if(askedFor && warning.path===new URL(postUrl).pathname && warning.signedIn && !warning.article && /^(?:this post (?:has been|was) (?:deleted|removed)|this post is no longer on instagram)\.?$/im.test(warning.text) && !/private|log in|sign in/i.test(warning.text)){
   throw Object.assign(Error('Instagram explicitly reported this post removed.'),{code:'POST_UNAVAILABLE',removalNotice:true});
 }
 if(postUrl){const metadata=await evalPage(`(()=>{const caption=document.querySelector('main article h1')?.textContent?.trim()||document.querySelector('meta[property="og:description"]')?.content||'';const hasVideo=!!document.querySelector('main video');const description=document.querySelector('meta[property="og:description"]')?.content||'';const username=(description.match(/-\s*([A-Za-z0-9._]+)\s+on\s+/)||description.match(/^\s*([A-Za-z0-9._]+)\s+on\s+/))?.[1]||null;const imageUrls=Array.from(document.querySelectorAll('main article img')).map(img=>{const variants=(img.srcset||'').split(',').map(s=>s.trim().split(/\\s+/)).filter(v=>v[0]).sort((a,b)=>(parseInt(b[1])||0)-(parseInt(a[1])||0));return variants[0]?.[0]||img.currentSrc||img.src;});return {caption,username,captionSource:'visible_heading_or_meta_description',postedAt:document.querySelector('main article time[datetime]')?.getAttribute('datetime')||null,hasVideo,imageUrls:[...new Set(imageUrls)],thumbnailUrl:document.querySelector('meta[property="og:image"]')?.content||imageUrls[0]||document.querySelector('main video')?.getAttribute('poster')||null,pageTitle:document.title};})()`);
    // Instagram's own list of this post's items: how many there are, what kind each
    // one is, and their file addresses. It is the only thing a hand-off trusts. It
    // comes from the same page load, so no extra request is made.
    const code=new URL(postUrl).pathname.split('/').filter(Boolean).pop();
    // The page can add the list a few seconds after the rest, so look a few more times before giving up (25 Dec 2026).
    // Slow posts need time for their own media list. Skip extra waits when a preview is ready.
    // Still check for the exact media once on an explicit error page. Empty or slow
    // pages without that notice get all six chances to finish loading.
    const unavailable=!warning.article&&!metadata.thumbnailUrl&&!metadata.hasVideo&&
      missingPreviewReason(warning).startsWith('Instagram');
    const looks=unavailable||(captureThumbnail===true && (metadata.thumbnailUrl||metadata.hasVideo))?1:6;
    for(let look=0;look<looks&&!metadata.itemList;look++){
      if(look)await wait(2000);
      metadata.itemList=postItemList(await evalPage(`Array.from(document.querySelectorAll('script[type="application/json"]')).map(s=>s.textContent||'').filter(t=>t.includes('${POST_ANSWER}')&&t.includes(${JSON.stringify(code)})).slice(0,6)`),code);
    }
    metadata.mediaCount=metadata.itemList?.itemCount??null;
    if(metadata.itemList)metadata.hasVideo=metadata.itemList.items.some(item=>item.kind==='video');
    // A private notice must refer to this exact signed-in page. A redirect,
    // login prompt, suggested article or genuine media never counts as proof.
    if(!metadata.itemList&&!warning.article&&warning.signedIn&&warning.path===new URL(postUrl).pathname&&
      /^this account is private[.!]?$/im.test(warning.text)&&!/log in|sign in/i.test(warning.text)){
      throw Object.assign(Error('Instagram shows a private account.'),{code:'POST_UNAVAILABLE',privateNotice:true});
    }
    // Some error screens still contain suggested videos. The tab title can identify
    // an error even when those suggestions make the page look like a real post.
    if(!metadata.itemList&&/^page not found\s*[•·|–-]\s*instagram$/i.test(metadata.pageTitle?.trim()||'')){
      throw Object.assign(Error('Instagram shows an unavailable page. Removal is unconfirmed.'),{code:'POST_UNAVAILABLE'});
    }
    // Never use a suggested post or its avatar on an unavailable page.
    if(!metadata.itemList&&!warning.article){
      const reason=missingPreviewReason(warning);
      if(reason.startsWith('Instagram'))throw Object.assign(Error(reason),{code:'POST_UNAVAILABLE'});
    }
if(captureThumbnail){
    // 'optional': a missing preview picture must not lose the rest of what was read from the page.
    const notNeeded=value=>error=>{if(captureThumbnail==='optional')return value;throw error;};
    // Read the actual cover at its own aspect ratio, with no surrounding browser background.
    const first=metadata.itemList?.items?.[0];
    // Only trust the matched item list during verification. Page metadata can include suggestions.
    const cover=(first?.kind==='image'?first.url:first?.coverUrl)||(captureThumbnail==='cover-only'?null:metadata.thumbnailUrl);
    if(onInstagramMediaServer(cover)){
      try{
        const response=await page('Runtime.evaluate',{awaitPromise:true,returnByValue:true,expression:`(async()=>{
          const image=new Image();
          image.crossOrigin='anonymous';
          image.src=${JSON.stringify(cover)};
          await Promise.race([image.decode(),new Promise(resolve=>setTimeout(resolve,3500))]);
          if(image.naturalWidth<120||image.naturalHeight<120)return null;
          const canvas=document.createElement('canvas');
          const scale=Math.min(1,512/Math.max(image.naturalWidth,image.naturalHeight));
          canvas.width=Math.round(image.naturalWidth*scale);
          canvas.height=Math.round(image.naturalHeight*scale);
          const ctx=canvas.getContext('2d');
          ctx.drawImage(image,0,0,canvas.width,canvas.height);
          return canvas.toDataURL('image/jpeg',0.88).split(',')[1];
        })()`});
        if(response.result?.value)return {...metadata,thumbnailBase64:response.result.value,thumbnailSource:'cover'};
      }catch{/* If the browser refuses the image, use the visible post below. */}
    }
    // Verification only accepts the actual cover, never a screenshot of nearby suggestions.
    if(captureThumbnail==='cover-only')return metadata;
    // Crop loaded media in place so a profile icon or blank CDN page cannot become the cover.
    const rect=await evalPage(`(()=>{
      const r=Array.from(document.querySelectorAll('main article img,main article video,main video'))
        .filter(el=>el.naturalWidth||el.videoWidth||el.poster)
        .map(el=>el.getBoundingClientRect())
        .filter(r=>r.width>=120&&r.height>=120&&r.right>0&&r.left<innerWidth&&r.bottom>0&&r.top<innerHeight)
        .sort((a,b)=>b.width*b.height-a.width*a.height)[0];
      return r?{x:Math.max(0,r.left+scrollX),y:Math.max(0,r.top+scrollY),width:r.width,height:r.height}:null;
    })()`).catch(notNeeded(null));
    if(blocked)throw Object.assign(Error('Instagram access check.'),{safetyStop:true});
    if(!rect){
      if(captureThumbnail==='optional')return metadata;
      // An unavailable screen can appear several seconds after navigation.
      const latest=await evalPage(`({text:document.body?.innerText||'',path:location.pathname})`);
      if(syncWarning({...latest,blocked}))throw Object.assign(Error('Instagram access check.'),{safetyStop:true});
      const reason=missingPreviewReason(latest);
      throw Object.assign(Error(reason),{code:reason.startsWith('Instagram')?'POST_UNAVAILABLE':'NO_PREVIEW'});
    }
    const shot=await page('Page.captureScreenshot',{format:'jpeg',captureBeyondViewport:true,quality:90,clip:{...rect,scale:1}}).catch(notNeeded({}));
    if(!shot.data){if(captureThumbnail==='optional')return metadata;throw Error('The thumbnail could not be captured.');}
    return {...metadata,thumbnailBase64:shot.data,thumbnailSource:'article'};
  }
  if(captureVideo){if(blocked)throw Object.assign(Error('Instagram requires attention.'),{safetyStop:true});const response=await Promise.race([cdp.send('Runtime.evaluate',{expression:referenceRecorderScript(),awaitPromise:true,returnByValue:true},sessionId),new Promise((_,reject)=>{const timer=setTimeout(()=>reject(Error('Recording timed out.')),110000);timer.unref();})]);const media=response.result?.value;if(blocked||media?.safetyStop)throw Object.assign(Error('Instagram requires attention.'),{safetyStop:true});if(!media?.base64)throw Error('A full browser recording was unavailable.');return {...media,bytes:Buffer.from(media.base64,'base64'),base64:undefined};}return metadata;}
 let saved=await evalPage(`Array.from(document.querySelectorAll('a[href]')).map(a=>a.href).find(h=>{try{return new URL(h).origin===location.origin&&/^\\/[^/]+\\/saved\\/?$/.test(new URL(h).pathname)}catch{return false}})||null`);if(!saved)saved=await evalPage(`(()=>{const a=Array.from(document.querySelectorAll('a[href]')).find(a=>/^\\/[^/]+\\/?$/.test(new URL(a.href).pathname)&&new URL(a.href).origin===location.origin&&(/profile/i.test((a.getAttribute('aria-label')||'')+' '+a.innerText)||a.querySelector('img[alt*=profile]')));return a?new URL(new URL(a.href).pathname.replace(/\\/?$/,'/')+'saved/',location.origin).href:null})()`);if(!saved)throw Error('Signed-in Saved page link was not found.');await page('Page.navigate',{url:saved});await wait(4500);
 warning=await evalPage(`({path:location.pathname,text:document.body?.innerText||'',password:!!document.querySelector('input[type=password]'),captcha:!!document.querySelector('iframe[src*=captcha]'),alert:!!document.querySelector('[role=alert]')?.textContent?.trim(),dialog:!!document.querySelector('[role=dialog]')?.textContent?.trim()})`);if(syncWarning({...warning,blocked}))throw Object.assign(Error('Instagram access check.'),{safetyStop:true,signal:accessSignal({...warning,blocked})});
 if(collection){const target=JSON.stringify(collection.trim().toLowerCase());let collectionUrl=null;for(let attempt=0;attempt<4&&!collectionUrl;attempt++){const check=await evalPage(`({path:location.pathname,text:document.body?.innerText||'',password:!!document.querySelector('input[type=password]'),captcha:!!document.querySelector('iframe[src*=captcha]'),alert:!!document.querySelector('[role=alert]')?.textContent?.trim(),dialog:!!document.querySelector('[role=dialog]')?.textContent?.trim()})`);if(syncWarning({...check,blocked}))throw Object.assign(Error('Instagram access check.'),{safetyStop:true});collectionUrl=await evalPage(`Array.from(document.querySelectorAll('a[href]')).find(a=>{try{return new URL(a.href).origin===location.origin&&new URL(a.href).pathname.includes('/saved/')&&((a.innerText||'').split('\\n')[0].trim().toLowerCase()===${target}||(a.getAttribute('aria-label')||'').trim().toLowerCase()===${target})}catch{return false}})?.href||null`);if(!collectionUrl){await wait(4500);await evalPage('window.scrollBy(0,500)');}}if(!collectionUrl)throw Error('The reference saved collection could not be found.');await page('Page.navigate',{url:collectionUrl});await wait(4500);}
 const allPosts=await evalPage(`Array.from(document.querySelectorAll('a[href]')).map(a=>a.href).find(h=>{try{return new URL(h).origin===location.origin&&/\\/saved\\/all-posts\\/?$/.test(new URL(h).pathname)}catch{return false}})||null`);if(allPosts&&!collection){await page('Page.navigate',{url:allPosts});await wait(4500);}
 // Reads the post grid on whatever Saved page is open. Same checks for every page.
 // Up to 400 post links are read from the page (Codex audit, 20 Dec 2026): reading past known posts needs the links below the first 30. The
 // number of posts taken is still limited by collectSaved.
 const readGrid=options=>collectSaved({active,wait,snapshot:async()=>({...await evalPage(`({path:location.pathname,text:document.body?.innerText||'',password:!!document.querySelector('input[type=password]'),captcha:!!document.querySelector('iframe[src*=captcha]'),alert:!!document.querySelector('[role=alert]')?.textContent?.trim(),dialog:!!document.querySelector('[role=dialog]')?.textContent?.trim(),savedPage:/\\/saved(?:\\/|$)/.test(location.pathname),links:Array.from(document.querySelectorAll('main a[href]')).map(a=>a.href).filter(h=>/\\/(?:p|reels?)\\//.test(h)).slice(0,400)})`),blocked}),/* Goes to the bottom of what is loaded, so each look shows the next batch. A 500-pixel step needed several looks per batch and ran out early (25 Dec 2026). */scroll:()=>evalPage('window.scrollBy(0,document.body.scrollHeight||500)'),...options});
 // A repair reads the existing grid pictures without opening each post or importing anything.
 if(previews){
   const {repairGrid}=await import('./grid-previews.mjs');
   // Wait for the last tile before the cleanup below closes the browser.
   return await repairGrid({evalPage,wait,active,blocked:()=>blocked,...previews});
 }
 const result=await readGrid({known,limit,skip});
 // The hand-off already knows its collection. Normal sync asks which collections the new posts are in.
 if(collection||!result.items.length||!active())return result;
 return {...result,...await labelCollections(result.items,saved)};
 // Records on each new post the name of every Saved collection that contains it.
 async function labelCollections(items,savedUrl){
  const pending=new Map(items.map(item=>[item.shortcode,item]));
  await page('Page.navigate',{url:savedUrl});await wait(4500);
  // Find the collection tiles. Instagram loads them as you scroll, so look until two looks add nothing.
  const tiles=new Map();let quiet=0;
  for(let attempt=0;attempt<8&&quiet<2&&active();attempt++){
   const check=await evalPage(`({path:location.pathname,text:document.body?.innerText||'',password:!!document.querySelector('input[type=password]'),captcha:!!document.querySelector('iframe[src*=captcha]'),alert:!!document.querySelector('[role=alert]')?.textContent?.trim(),dialog:!!document.querySelector('[role=dialog]')?.textContent?.trim()})`);
   if(syncWarning({...check,blocked}))throw Object.assign(Error('Instagram access check.'),{safetyStop:true});
   const before=tiles.size;
   for(const tile of await evalPage(COLLECTION_TILES)||[])if(!tiles.has(tile.url))tiles.set(tile.url,tile.name);
   quiet=tiles.size>before?0:quiet+1;
   if(quiet<2){await evalPage('window.scrollBy(0,500)');await wait(4500);}
  }
  const named=[...tiles].filter(([,name])=>name);
  let collectionsChecked=0;
  for(const [url,name] of named.slice(0,COLLECTION_LIMIT)){
   if(!active())break;
   await page('Page.navigate',{url});await wait(4500);
   // Newest saves come first, so stop at the first post that is not one of the new ones.
   const found=await readGrid({known:id=>!pending.has(id),limit:pending.size});
   for(const match of found.items){const item=pending.get(match.shortcode);if(!item.collections.includes(name))item.collections.push(name);}
   collectionsChecked++;
  }
  return {collectionsChecked,collectionsSkipped:tiles.size-collectionsChecked};
 }
 }finally{remove();await browser.stop();}
}
