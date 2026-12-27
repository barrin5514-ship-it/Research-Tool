// Check one post at a time in Research Agent's own signed-in browser.
import {setTimeout as pause} from 'node:timers/promises';

export async function verifyPosts({store,browser,ids,wait=pause,onProgress=()=>{}}) {
  // Manual checks can include selected posts with no prior warning.
  const posts=ids?[...new Set(ids)].filter(id=>{
    const video=store.get(id);
    return video&&video.status!=='running';
  }).map(id=>({id})):store.postChecks().filter(row=>row.state==='review');
  let done=0,trashed=0,available=0,stopped=null;
  let first=true;
  for(const {id} of posts) {
    if(!/^[A-Za-z0-9_-]+$/.test(id))continue;
    let state='review',firstNotice;
    for(let attempt=0;attempt<2;attempt++){
      if(!first)await wait(20000);
      first=false;
      try{
        // Read the exact shortcode, even for an old handoff without a library entry.
        const page=await browser.referenceMetadata('https://www.instagram.com/p/'+id+'/');
        if(page?.itemList?.items?.length)state='available';
        break;
      }catch(error){
        if(error.code==='BROWSER_BUSY'){stopped='The Instagram browser is busy. Close it and try again.';break;}
        if(error.safetyStop){stopped='Instagram needs a sign-in or security check. Verification paused.';break;}
        const notice=error.removalNotice===true?'removed':error.privateNotice===true?'private':null;
        if(error.code!=='POST_UNAVAILABLE'||!notice||error.redirected)break;
        if(attempt===0)firstNotice=notice;
        // A second independent page load must give the same explicit notice.
        if(attempt===1&&firstNotice===notice)state='trash';
      }
    }
    if(stopped)break;
    // A late result must not hide an active post.
    if(store.get(id)?.status==='running')continue;
    store.setPostCheck(id,state);
    if(state==='trash'){
      // Restore never resumes a queued send.
      store.setSetting('personafy-waiting',store.setting('personafy-waiting',[]).filter(code=>code!==id));
      trashed++;
    }
    if(state==='available')available++;
    onProgress({done:++done,total:posts.length});
  }
  return {done,total:posts.length,stopped,message:stopped||('Checked '+done+'. Available '+available+'. Moved to Trash '+trashed+'. Still uncertain '+(done-available-trashed)+'.')};
}
