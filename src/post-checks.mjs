// Check one post at a time in Research Agent's own signed-in browser.
import {setTimeout as pause} from 'node:timers/promises';

import {saveThumbnail,thumbnailVideos} from './thumbnails.mjs';
import {prepareJpeg} from './post-enrichment.mjs';

export async function verifyPosts({store,browser,ids,thumbnailRoot,prepareThumbnail=prepareJpeg,wait=pause,onProgress=()=>{}}) {
  // Manual checks can include selected posts with no prior warning.
  const posts=ids?[...new Set(ids)].filter(id=>{
    const video=store.get(id);
    return video&&video.status!=='running';
  }).map(id=>({id})):store.postChecks().filter(row=>row.state==='review');
  let done=0,trashed=0,available=0,stopped=null;
  // Only request a picture for library posts that are still missing one.
  const missing=new Set(thumbnailRoot?(await thumbnailVideos(store.list(),thumbnailRoot))
    .filter(v=>!v.thumbnailUrl&&!v.result?.extraction?.fixture).map(v=>v.id):[]);
  // Count the last outcome per post without logging private links or page text.
  const reasons={redirected:0,private:0,unavailable:0,unconfirmed:0,unreadable:0};
  let first=true;
  for(const {id} of posts) {
    if(!/^[A-Za-z0-9_-]+$/.test(id))continue;
    // The owner may manually trash or restore a post while a long batch runs.
    const previous=store.postChecks().find(row=>row.id===id);
    if(previous?.state==='trash')continue;
    let state='review',reason='unreadable';
    for(let attempt=0;attempt<2;attempt++){
      if(!first)await wait(20000);
      first=false;
      try{
        // Read the exact shortcode, even for an old handoff without a library entry.
        reason='unreadable';
        const keepCover=missing.has(id);
        const page=await browser.referenceMetadata('https://www.instagram.com/p/'+id+'/',{keepCover});
        if(page?.itemList?.code && page.itemList.code!==id)break;
        if(page?.itemList?.items?.length){
          state='available';
          // A bad image should never change the verdict or overwrite a concurrent repair.
          if(keepCover&&page.itemList.code===id&&page.thumbnailSource==='cover'&&page.thumbnailBase64){
            try{
              const jpeg=await prepareThumbnail(Buffer.from(page.thumbnailBase64,'base64'));
              const current=store.get(id);
              if(current&&current.status!=='running')await saveThumbnail(thumbnailRoot,id,jpeg,{missingOnly:true});
            }catch{/* Leave this cover for a later repair. */}
          }
        }
        break;
      }catch(error){
        if(error.code==='BROWSER_BUSY'){stopped='The Instagram browser is busy. Close it and try again.';break;}
        if(error.safetyStop){stopped='Instagram needs a sign-in or security check. Verification paused.';break;}
        // Losing access to a private account does not prove the post was deleted.
        if(error.code!=='POST_UNAVAILABLE'){reason='unreadable';break;}
        if(error.redirected){reason='redirected';break;}
        if(error.privateNotice){reason='private';break;}
        if(error.removalNotice!==true){reason='unavailable';break;}
        // Only the first explicit removal can trigger this second independent visit.
        reason='unconfirmed';
        if(attempt===1)state='trash';
      }
    }
    if(stopped)break;
    // A late result must not hide an active post.
    if(store.get(id)?.status==='running')continue;
    const latest=store.postChecks().find(row=>row.id===id);
    if(latest?.state!==previous?.state||latest?.checked!==previous?.checked)continue;
    store.setPostCheck(id,state);
    if(state==='trash'){
      // Restore never resumes a queued send.
      store.setSetting('personafy-waiting',store.setting('personafy-waiting',[]).filter(code=>code!==id));
      trashed++;
    }
    if(state==='review')reasons[reason]++;
    if(state==='available')available++;
    onProgress({done:++done,total:posts.length});
  }
  // Explain why a missing image stayed in Review, including mixed batches.
  const details=Object.entries(reasons).filter(([,count])=>count).map(([label,count])=>count+' '+label).join(', ');
  return {done,total:posts.length,stopped,message:stopped||('Checked '+done+'. Available '+available+'. Moved to Trash '+trashed+'. Still uncertain '+(done-available-trashed)+(details?' ('+details+')':'')+'.')};
}
