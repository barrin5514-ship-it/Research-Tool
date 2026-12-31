// Recover only covers already loaded by Instagram. Keep real captions and analysis untouched.
import {savedPostLink,syncWarning,SKIP_PAGE_LIMIT} from './saved-sync.mjs';
import {saveThumbnail,thumbnailVideos} from './thumbnails.mjs';

// Work on a small copy of the image so hundreds of covers stay within the JPEG size limit.
function readTiles(wanted){
  const tiles=[];
  for(const a of document.querySelectorAll('main a[href]')){
    if(!wanted.includes(a.href))continue;
    const img=a.querySelector('img');
    if(!img?.complete||img.naturalWidth<120||img.naturalHeight<120)continue;
    try{
      const canvas=document.createElement('canvas');
      const scale=Math.min(1,480/Math.max(img.naturalWidth,img.naturalHeight));
      canvas.width=Math.round(img.naturalWidth*scale);
      canvas.height=Math.round(img.naturalHeight*scale);
      const ctx=canvas.getContext('2d');
      ctx.drawImage(img,0,0,canvas.width,canvas.height);
      // Avoid saving blank tiles or black placeholders.
      const pixels=ctx.getImageData(0,0,canvas.width,canvas.height).data;
      let low=255,high=0;
      for(let i=0;i<pixels.length;i+=64){
        const light=(pixels[i]+pixels[i+1]+pixels[i+2])/3;
        low=Math.min(low,light);high=Math.max(high,light);
      }
      if(high-low<25)continue;
      let data=canvas.toDataURL('image/jpeg',0.87);
      if(data.length>174000)data=canvas.toDataURL('image/jpeg',0.72);
      tiles.push({href:a.href,data:data.split(',')[1]});
    }catch{/* The browser can refuse access to an image. Leave that post for individual repair. */}
  }
  return tiles;
}

export async function repairGrid({evalPage,wait,active,blocked,store,thumbnailRoot,onProgress=()=>{},onTile=()=>{},pages=SKIP_PAGE_LIMIT}){
  // A manual repair has a fixed upper bound, even if scrolling never ends.
  if(!Number.isInteger(pages)||pages<1||pages>180)throw Error('Choose 1 to 180 grid screens.');
  const videos=await thumbnailVideos(store.list(),thumbnailRoot);
  const missing=new Set(videos.filter(v=>!v.thumbnailUrl&&!v.result?.extraction?.fixture&&v.status!=='running').map(v=>v.id));
  // A named post link identifies its creator even if the export contained no title.
  const untitled=new Set(videos.filter(v=>/^Instagram (post|video)$/i.test(v.title)&&!v.result&&!v.error).map(v=>v.id));
  const seen=new Set();
  let done=0,stalls=0;
  for(let page=0;page<pages&&active()&&missing.size;page++){
    // Stop at the first Instagram warning, including one that arrives while scrolling.
    const state=await evalPage(`({path:location.pathname,text:document.body?.innerText||'',password:!!document.querySelector('input[type=password]'),captcha:!!document.querySelector('iframe[src*=captcha]'),alert:!!document.querySelector('[role=alert]')?.textContent?.trim(),dialog:!!document.querySelector('[role=dialog]')?.textContent?.trim(),links:Array.from(document.querySelectorAll('main a[href]'),a=>a.href)})`);
    if(syncWarning({...state,blocked:blocked()})||!state.path.includes('/saved/'))throw Object.assign(Error('Check the Instagram sign-in.'),{safetyStop:true});
    const before=seen.size,targets=new Map();
    for(const href of state.links){
      if(!href.startsWith('https://www.instagram.com/'))continue;
      let id;
      try{id=savedPostLink(href).shortcode;}catch{continue;}
      seen.add(id);
      if(untitled.has(id)){
        const creator=new URL(href).pathname.match(/^\/([A-Za-z0-9._]{1,30})\/(?:p|reels?)\//)?.[1];
        if(creator){
          // Recheck before writing so a newly analyzed caption always wins.
          const current=store.get(id);
          if(current&&!current.result&&current.status!=='running'&&/^Instagram (post|video)$/i.test(current.title)){
            store.updateVideoMetadata(id,{title:'Instagram post from @'+creator});
          }
          untitled.delete(id);
        }
      }
      if(missing.has(id))targets.set(href,id);
    }
    // Match by exact link, since the order can change as Instagram loads another row.
    const links=[...targets.keys()];
    for(let i=0;i<links.length&&active();i+=12){
      const tiles=await evalPage('('+readTiles.toString()+')('+JSON.stringify(links.slice(i,i+12))+')');
      for(const {href,data} of tiles){
        const id=targets.get(href);
        if(!missing.has(id)||!data||data.length>174764)continue;
        // Only write bounded JPEGs and never replace a preview made during this pass.
        const bytes=Buffer.from(data,'base64');
        if(bytes.length>128*1024||bytes[0]!==255||bytes[1]!==216||bytes.at(-2)!==255||bytes.at(-1)!==217)continue;
        await saveThumbnail(thumbnailRoot,id,bytes,{missingOnly:true});
        // Report only exact links with a real, saved image.
        onTile(id);
        missing.delete(id);
        done++;
      }
    }
    onProgress({page:page+1,targets:targets.size,seen:seen.size,done,remaining:missing.size});
    stalls=seen.size===before?stalls+1:0;
    if(blocked())throw Object.assign(Error('Instagram access check.'),{safetyStop:true});
    if(stalls>=2||page+1>=pages||!active()||!missing.size)break;
    await evalPage('window.scrollBy(0,document.body.scrollHeight||500)');
    await wait(4500);
  }
  return {done,seen:seen.size,remaining:missing.size};
}
