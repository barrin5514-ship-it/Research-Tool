import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {homedir,freemem} from 'node:os';
import {join} from 'node:path';
const cli=(...args)=>promisify(execFile)(join(homedir(),'.lmstudio','bin','lms.exe'),args,{windowsHide:true,timeout:180000});
const models=async()=> (await (await fetch('http://127.0.0.1:1234/api/v0/models',{redirect:'error',signal:AbortSignal.timeout(6000)})).json()).data;
// Both workers share one model load. The last worker releases only a model we loaded.
export function onDemand(analyze){
 let loading,closing,users=0;
 async function load(){
   const list=await models();
   if(list.some(x=>x.state==='loaded'&&x.id==='personafy-visual'))throw Error('Personafy is using the GPU. Retry when its picture job finishes.');
   if(!list.some(x=>x.state==='loaded'&&x.id==='research-vision')){
    // Only the small Qwen vision model may use this full GPU offload path.
    const gpu=[];
    if(freemem()<4*1024**3){
     let available=0;
     try{
      const {stdout}=await promisify(execFile)('C:/Windows/System32/nvidia-smi.exe',['--query-gpu=memory.free','--format=csv,noheader,nounits'],{windowsHide:true,timeout:5000});
      available=Number(stdout.trim());
     }catch{}
     if(!(available>=5500 && freemem()>=2*1024**3))throw Error('Local vision needs 4 GB free RAM or 2 GB free RAM and 5500 MiB free GPU memory.');
     gpu.push('--gpu','max');
    }
    await cli('load','qwen3-vl-2b-instruct','--identifier','research-vision','-c','8192','--parallel',freemem()>=8*1024**3?'2':'1','--ttl','240',...gpu,'-y');
    return true;
   }
   return false;
 }
 return async input=>{
   while(closing)await closing;
   input.signal?.throwIfAborted();
   users++;
   let owned=false;
   try{
     loading??=load();
     owned=await loading;
     input.signal?.throwIfAborted();
     return await analyze(input);
   }finally{
     if(--users===0){
       loading=null;
       if(owned){
         closing=cli('unload','research-vision').catch(()=>console.warn('Local model will expire on idle timeout.')).finally(()=>{closing=null;});
         await closing;
       }
     }
   }
 };
}
