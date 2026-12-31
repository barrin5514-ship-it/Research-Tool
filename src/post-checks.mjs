// Verify one link at a time. A failed lookup never counts as a deletion.
import {setTimeout as pause} from 'node:timers/promises';
import {saveThumbnail,thumbnailVideos} from './thumbnails.mjs';
import {prepareJpeg} from './post-enrichment.mjs';
import {decision,recordCheck,publicPreview} from './availability.mjs';

export async function verifyPosts({store,browser,ids,thumbnailRoot,prepareThumbnail=prepareJpeg,wait=pause,
  onProgress=()=>{},advanced=false,preview=publicPreview,active=()=>true,now=Date.now}){
  const checks=new Map(store.postChecks().map(row=>[row.id,row]));
  const posts=ids?[...new Set(ids)].filter(id=>store.checkVideo(id)):
    [...checks.values()].filter(row=>row.state==='review').map(row=>row.id);
  const total=posts.length,tiles=new Set(),profiles=new Map();
  const counts={available:0,trash:0,private:0,archived:0,review:0};
  const reasons={redirected:0,private:0,unavailable:0,unconfirmed:0,unreadable:0};
  let done=0,covers=0,stopped=null,first=true;
  const progress=stage=>onProgress({done,total,covers,stage});
  // Separate every page visit, including second opinions, and respect Stop during a delay.
  async function visit(stage,read){
    progress(stage);
    if(!first)await wait(20000);
    if(!active())throw Object.assign(Error('Paused'),{paused:true});
    first=false;
    return read();
  }
  const missing=new Set(thumbnailRoot?(await thumbnailVideos(store.list(),thumbnailRoot))
    .filter(v=>!v.thumbnailUrl&&!v.result?.extraction?.fixture).map(v=>v.id):[]);
  try{
    // A shared grid scan is cheaper than opening a collection for every single link.
    if(advanced&&!ids&&total&&thumbnailRoot&&browser.collectSaved&&missing.size){
      await visit('Checking Saved collections',()=>browser.collectSaved({active,previews:{
        store,thumbnailRoot,pages:150,onTile:id=>{tiles.add(id);covers++;},
        onProgress:p=>progress('Saved · screen '+p.page)
      }}));
    }
    for(const id of posts){
      if(!active())break;
      const row=checks.get(id)||{},video=store.checkVideo(id);
      const old=store.checkStamp(id);
      // Skip rows manually restored or moved while we were scrolling through Saved.
      if(!/^[\w-]{1,64}$/.test(id)||video?.status==='running'||old?.state==='trash'||
        (old&&(old.state!==row.state||old.checked!==row.checked))){
        done++;progress('List changed');continue;
      }
      const keepCover=missing.has(id)||['archived','private'].includes(row.state);
      let reason=tiles.has(id)?'available':'unreadable',owner,photo;
      if(reason!=='available')for(let attempt=0;attempt<2;attempt++){
        try{
          const page=await visit(attempt?'Confirming removal':'Checking signed-in post',
            ()=>browser.referenceMetadata('https://www.instagram.com/p/'+id+'/',{keepCover}));
          reason='unreadable';
          if(page?.itemList?.code&&page.itemList.code!==id)break;
          if(page?.itemList?.items?.length){
            reason='available';
            // Verification accepts only the requested media cover, never a screenshot.
            if(keepCover&&page.itemList.code===id&&page.thumbnailSource==='cover'&&page.thumbnailBase64){
              try{photo=await prepareThumbnail(Buffer.from(page.thumbnailBase64,'base64'));}catch{/* Try the embed below. */}
            }
          }
          break;
        }catch(error){
          if(error.paused||error.safetyStop||error.code==='BROWSER_BUSY')throw error;
          if(error.code!=='POST_UNAVAILABLE'){
            if(advanced)throw error;
            reason='unreadable';break;
          }
          if(error.redirected){reason='redirected';break;}
          if(error.privateNotice){reason='private';break;}
          if(!error.removalNotice){reason='unavailable';break;}
          // Only two explicit signed-in notices on the exact post can move it to Trash.
          reason=attempt===1?'trash':'unconfirmed';
        }
      }
      if(advanced&&!tiles.has(id)&&reason!=='private'&&(reason!=='available'||(keepCover&&!photo))){
        try{
          const image=await visit('Checking public preview',()=>preview(id));
          if(image){reason='available';if(keepCover)photo=image;}
        }catch(error){
          if(error.paused||error.safetyStop)throw error;
          // A network failure is not evidence of persistent unavailability.
          if(reason!=='available'&&reason!=='trash')reason='unreadable';
        }
      }
      // Only a named Saved permalink or verified owner label can identify a creator.
      owner=video?.url?.match(/^https:\/\/www\.instagram\.com\/([\w.]{1,30})\/(?:p|reels?)\//)?.[1]
        ||video?.title?.match(/^Instagram post from @([\w.]{1,30})$/)?.[1];
      if(advanced&&owner&&browser.creatorStatus&&['unavailable','redirected'].includes(reason)){
        if(!profiles.has(owner))profiles.set(owner,await visit('Checking creator profile',()=>browser.creatorStatus(owner)));
        if(profiles.get(owner)==='private')reason='private';
      }
      if(!active())break;
      const latest=store.checkStamp(id),current=store.checkVideo(id);
      if(latest?.state!==old?.state||latest?.checked!==old?.checked||current?.status==='running'||(video&&!current)){
        done++;progress('List changed');continue;
      }
      if(photo&&current&&thumbnailRoot){
        try{await saveThumbnail(thumbnailRoot,id,photo,{missingOnly:true});covers++;}catch{/* Keep the verified verdict. */}
      }
      // Legacy one-off callers keep ambiguous posts visible. The dashboard schedules follow-ups.
      const time=now();
      const result=advanced?decision(row,reason,time):{state:['available','trash'].includes(reason)?reason:'review'};
      recordCheck(store,id,result,reason,time);
      counts[result.state]++;
      if(reason in reasons)reasons[reason]++;
      done++;progress('Checked');
    }
  }catch(error){
    stopped=error.paused?'Verification paused.':error.code==='BROWSER_BUSY'?'The Instagram browser is busy. Close it and try again.':
      error.safetyStop?'Instagram needs a sign-in or security check. Verification paused.':'Check the Instagram connection before continuing.';
  }
  if(!active())stopped='Verification paused.';
  const details=Object.entries(reasons).filter(([,count])=>count).map(([label,count])=>count+' '+label).join(', ');
  const message='Checked '+done+'. Available '+counts.available+'. Moved to Trash '+counts.trash+
    '. Private '+counts.private+'. Archived '+counts.archived+'. Covers '+covers+'. Still uncertain '+counts.review+(details?' ('+details+')':'')+'.';
  // A retry starts at the interrupted post, even if the app restarts.
  const pending=stopped?posts.slice(done):[];
  return {done,total,covers,stopped,pending,message:stopped||message,stage:'',counts,reasons};
}
