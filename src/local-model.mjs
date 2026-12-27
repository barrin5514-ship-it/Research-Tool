// Loads a local vision model for one job or one batch and releases its graphics memory afterward.
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {homedir} from 'node:os';
import {join} from 'node:path';
import {LocalVideoError,createLocalVideoWatcher} from './local-video.mjs';
const run=promisify(execFile);
const lms=(...args)=>run(join(homedir(),'.lmstudio','bin','lms.exe'),args,{windowsHide:true,timeout:180000});
const listed=async()=>(await (await fetch('http://127.0.0.1:1234/api/v0/models',{redirect:'error',signal:AbortSignal.timeout(6000)})).json()).data;
const freeGpu=async()=>{try{return Number((await run('C:/Windows/System32/nvidia-smi.exe',['--query-gpu=memory.free','--format=csv,noheader,nounits'],{windowsHide:true,timeout:5000})).stdout.trim())||0;}catch{return 0;}};
// The better model first; the smaller one when less graphics memory is free. needs: free graphics memory in MiB, measured on this laptop.
export const LOCAL_MODELS=[{name:'qwen3-vl-4b-instruct',needs:5500},{name:'qwen3-vl-2b-instruct',needs:3800}];
const IDENTIFIER='research-video';

/** Runs work(modelName) while the model is loaded. */
export function createLocalModel({cli=lms,models=listed,gpu=freeGpu,list=LOCAL_MODELS,keepWarm=false}={}){
  // Only the single analysis worker may keep its own model between posts in a batch.
  let warm;
  const release=async()=>{
    if(!warm)return;
    warm=undefined;
    await cli('unload',IDENTIFIER).catch(()=>{/* LM Studio also has an idle timeout. */});
  };
  const runModel=async(work,{signal}={})=>{
    let loaded;
    try{
      let known;
      try{known=await models();}catch{await cli('daemon','up');await cli('server','start','--bind','127.0.0.1','-p','1234');known=await models();}
      if(known.some(x=>x.state==='loaded'&&x.id==='personafy-visual'))throw Error('Personafy is using the graphics card.');
      // Reuse only a model loaded by this worker that LM Studio still reports as ready.
      const present=known.some(x=>x.state==='loaded'&&x.id===IDENTIFIER);
      if(warm&&present)loaded=warm;
      else{
        warm=undefined;
        // A copy left from an earlier run would take the memory this one needs.
        if(present)await cli('unload',IDENTIFIER).catch(()=>{});
        const free=await gpu();
        for(const model of list){
          if(free<model.needs)continue;
          signal?.throwIfAborted();
          try{await cli('load',model.name,'--identifier',IDENTIFIER,'-c','12288','--parallel','1','--gpu','max','--ttl','600','-y');loaded=model.name;break;}catch{/* try the smaller one */}
        }
        if(!loaded)throw Error('The graphics card is busy with something else.');
        warm=loaded;
      }
    }catch(error){
      await release();
      signal?.throwIfAborted();
      throw new LocalVideoError('The backup video model could not start. '+(/^(Personafy|The graphics)/.test(error?.message)?error.message:'Check that LM Studio is installed and open.'),{unavailable:true});
    }
    try{
      signal?.throwIfAborted();
      return await work(loaded,IDENTIFIER);
    }catch(error){
      await release();
      throw error;
    }finally{
      if(!keepWarm)await release();
    }
  };
  runModel.release=release;
  return runModel;
}

// Standalone checks release immediately. The server releases at the end of each batch.
export function createBackupWatcher({keepWarm=false,local=createLocalModel({keepWarm}),watcher=createLocalVideoWatcher}={}){
  const watch=input=>local((name,identifier)=>watcher({name,identifier})(input),input);
  watch.release=()=>local.release?.();
  return watch;
}
