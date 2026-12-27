// Check one post at a time in Research Agent's own signed-in browser.
import {setTimeout as pause} from 'node:timers/promises';

export async function verifyPosts({store,browser,wait=pause,onProgress=()=>{}}) {
  const posts=store.postChecks().filter(row=>row.state==='review');
  let done=0,trashed=0,available=0,stopped=null;
  let first=true;
  for(const {id} of posts) {
    if(!/^[A-Za-z0-9_-]+$/.test(id))continue;
    let state='review';
    for(let attempt=0;attempt<2;attempt++){
      if(!first)await wait(20000);
      first=false;
      try{
        // Read the exact shortcode, even for an old handoff without a library entry.
        const page=await browser.referenceMetadata('https://www.instagram.com/p/'+id+'/');
        if(page?.itemList?.items?.length)state='available';
        break;
      }catch(error){
        if(error.safetyStop){stopped='Instagram needs a sign-in or security check. Verification paused.';break;}
        if(error.code!=='POST_UNAVAILABLE'||error.removalNotice!==true)break;
        // A second independent page load must give the same explicit notice.
        if(attempt===1)state='trash';
      }
    }
    if(stopped)break;
    // A late result must not hide an active post.
    if(store.get(id)?.status==='running')continue;
    store.setPostCheck(id,state);
    if(state==='trash')trashed++;
    if(state==='available')available++;
    onProgress({done:++done,total:posts.length});
  }
  return {done,total:posts.length,stopped,message:stopped||('Checked '+done+'. Available '+available+'. Moved to Trash '+trashed+'. Still uncertain '+(done-available-trashed)+'.')};
}
