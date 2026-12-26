// Slideshows and photo posts. Every picture is made into a normal JPEG and every video is kept, so the whole post can be analyzed.
import {join} from 'node:path';
import {readFile,rm,rename,writeFile} from 'node:fs/promises';
export const SLIDES_FILE='slides.json';
export const MAX_SLIDES=20;
const NAME=/^slide-\d{1,2}\.(?:jpg|mp4)$/;

/** Saves the downloaded items under plain names, plus a small list so a later retry needs no new download. */
export async function saveSlides({folder,items,ffmpeg}){
  const slides=[],problems=[];
  for(const item of items.slice(0,MAX_SLIDES)){
    const name=`slide-${item.position}.${item.kind==='image'?'jpg':'mp4'}`,target=join(folder,name);
    try{
      // 1280 is enough to read small text in a picture, and keeps the files light.
      if(item.kind==='image'){await ffmpeg(['-nostdin','-hide_banner','-loglevel','error','-i',item.path,'-frames:v','1','-vf',"scale='min(1280,iw)':'min(1280,ih)':force_original_aspect_ratio=decrease",'-q:v','4','-y',target]);await rm(item.path,{force:true});}
      else await rename(item.path,target);
      slides.push({name,kind:item.kind,position:item.position});
    }catch(error){if(error?.code==='ABORTED'||error?.code==='TIMEOUT')throw error;problems.push(item.position);}
  }
  if(items.length>MAX_SLIDES)problems.push('after '+MAX_SLIDES);
  await writeFile(join(folder,SLIDES_FILE),JSON.stringify(slides));
  return {slides,problems};
}
// Only plain names written by saveSlides are accepted, so the list can never point outside its folder.
export async function readSlides(folder){
  try{const slides=JSON.parse(await readFile(join(folder,SLIDES_FILE),'utf8'));return Array.isArray(slides)&&slides.length&&slides.every(x=>NAME.test(x?.name)&&['image','video'].includes(x.kind)&&Number.isInteger(x.position))?slides:null;}catch{return null;}
}
// Picks at most `limit` pictures, spread evenly over the whole post.
export const spread=(list,limit)=>list.length<=limit?list:Array.from({length:limit},(_,i)=>list[Math.floor((i+.5)*list.length/limit)]);
