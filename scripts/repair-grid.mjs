// Run from the project folder. Repair missing covers and generic titles without starting analysis.
import {LibraryStore} from '../src/store.mjs';
import {createBrowserFallback} from '../src/browser-fallback.mjs';
import {existsSync} from 'node:fs';

const file='.research-data/library.sqlite';
if(!existsSync(file))throw Error('Run this from the Research Agent folder with an existing library.');
const store=new LibraryStore(file);
let stopped=false;
process.on('SIGINT',()=>{stopped=true;});
try{
  // Yield the browser if the owner starts a batch during this repair.
  const busy=store.db.prepare("SELECT 1 FROM videos WHERE status='running' LIMIT 1");
  const active=()=>!stopped&&!busy.get();
  if(!active())throw Error('Wait for the batch to finish.');
  const browser=await createBrowserFallback();
  const pages=Number(process.argv[2]||30);
  const result=await browser.collectSaved({active,previews:{
    store,thumbnailRoot:'.research-data/thumbnails',pages,
    onProgress:({page,done,remaining})=>console.log('Screen',page,'saved',done,'missing',remaining)
  }});
  console.log('Saved',result.done,'covers. Still missing',result.remaining);
}catch(error){
  // Never include browser errors that might reveal a private address.
  console.error(error.safetyStop?'Instagram access check. Repair stopped.':'Repair stopped. Check the screen count (1–180) and Research Agent browser.');
  process.exitCode=1;
}finally{store.close();}
