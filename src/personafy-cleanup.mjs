import {join,resolve,sep} from 'node:path';
import {readdir,lstat,unlink} from 'node:fs/promises';
import {fileURLToPath} from 'node:url';
import {safeDirectory,safeMediaPath,fileHash,validateMedia,POST_CODE} from './reference-media.mjs';
import {readPersonafyReferences} from './personafy-references.mjs';

// Only these original downloads are eligible. Never touch shared handoff or Personafy files.
const productionRoot=fileURLToPath(new URL('../.research-data/retained-media',import.meta.url));
const original=/^(?:input\.mp4|normalized\.webm|slide-\d{1,2}\.(?:mp4|jpg))$/;
export async function releaseCopies({store,retained=productionRoot,active=()=>true,onProgress=()=>{},audit=readPersonafyReferences,validate=validateMedia}){
 // Tests supply their own empty workspace. Production never takes paths from the dashboard.
 const rows=store.db.prepare("SELECT record_json FROM reference_handoffs WHERE json_extract(record_json,'$.status')='Done' AND code NOT IN (SELECT id FROM verified_personafy)").all().map(x=>JSON.parse(x.record_json));
 const stats={done:0,total:rows.length,verified:0,bytes:0,files:0};
 if(!rows.length)return stats;
 // Read active, complete metadata first. Decode and hash every file of a matching post below.
 const report=await audit({validate:async()=>true});
 const copies=new Map(report.posts.filter(p=>p.good).map(p=>[p.code,p]));
 for(const row of rows){
   if(!active())break;
   try{
     const id=row.code,copy=copies.get(id);
     if(typeof id!=='string'||!POST_CODE.test(id)||!copy||!row.files?.length||row.files.length>copy.files.length)continue;
     const verified=new Map();
     for(const key of copy.files){
       const file=await safeMediaPath(report.mediaRoot,key);
       if(file.path.toLowerCase().startsWith((resolve(retained)+sep).toLowerCase()))throw Error('Not independent');
       await validate(file.path);
       const hash=await fileHash(file.path);
       verified.set(hash,{...file,key});
     }
     if(!row.files.every(f=>verified.get(f.sha256)?.info.size===f.bytes))continue;
     if(!active()||store.get(id)?.status==='running'||!store.get(id))continue;
     let bytes=0;
     try{
       const folder=await safeDirectory(join(retained,id));
       for(const name of await readdir(folder)){
         if(!original.test(name))continue;
         const local=await safeMediaPath(folder,name);
         const hash=await fileHash(local.path),remote=verified.get(hash);
         if(!remote||!row.files.some(f=>f.sha256===hash))continue;
         // Recheck both files immediately before removing a byte-identical duplicate.
         const current=await safeMediaPath(report.mediaRoot,remote.key);
         if(current.path!==remote.path||await fileHash(current.path)!==hash)throw Error('Changed copy');
         const fresh=await lstat(local.path);
         if(!fresh.isFile()||fresh.nlink!==1||fresh.ino!==local.info.ino||fresh.mtimeMs!==local.info.mtimeMs||fresh.size!==current.info.size)continue;
         if(!active()||store.get(id)?.status==='running')break;
         await unlink(local.path);
         bytes+=fresh.size;stats.bytes+=fresh.size;stats.files++;
       }
     }catch(error){if(error.code!=='ENOENT')throw error;}
     if(!active())break;
     // The receipt prevents reimport and repeat sends. Keep history and shared files intact.
     store.db.prepare('INSERT OR IGNORE INTO verified_personafy VALUES(?,?,?)').run(id,Date.now(),bytes);
     stats.verified++;
   }catch{ /* Any missing, changing or unreadable file leaves the post eligible for another audit. */ }
   finally{stats.done++;onProgress({...stats});}
 }
 return stats;
}
