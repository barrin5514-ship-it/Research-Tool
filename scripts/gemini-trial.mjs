// Compares the saved result with the new Gemini + DeepSeek result for up to five posts. Saved posts are never changed.
// Free look:  node --use-system-ca scripts/gemini-trial.mjs <post codes>
// Real run:   add --yes (DeepSeek costs at most $0.01 per post; Gemini uses the free tier)
import {readFile,writeFile,mkdir,rm,copyFile,readdir} from 'node:fs/promises';
import {homedir} from 'node:os';
import {dirname,join,resolve} from 'node:path';
import {fileURLToPath} from 'node:url';
import {parseEnv} from 'node:util';
import {LibraryStore} from '../src/store.mjs';
import {processVideo} from '../src/processor.mjs';
import {createBrowserFallback} from '../src/browser-fallback.mjs';
import {createWindowsExtraction} from '../src/windows-extraction.mjs';
import {createDeepSeekResearch} from '../src/deepseek.mjs';
import {createVideoWatcher,geminiModels} from '../src/gemini-video.mjs';
import {recordUsage} from '../src/deepseek-usage.mjs';

const ROOT=resolve(dirname(fileURLToPath(import.meta.url)),'..'),data=join(ROOT,'.research-data'),work=join(data,'gemini-trial');
const args=process.argv.slice(2),ids=args.filter(x=>!x.startsWith('--')).slice(0,5),real=args.includes('--yes'),downloadOnly=args.includes('--download-only');
if(!ids.length){console.error('Add up to five post codes.');process.exit(1);}
const env=parseEnv(await readFile(join(ROOT,'.env'),'utf8'));
const store=new LibraryStore(join(data,'library.sqlite'));
const names=result=>[...new Set((result?.recommendations||[]).map(r=>r.project))].join(', ')||result?.skipReason||'no category';
const lines=['# Old result next to the new one',''];
try{
  if(!real&&!downloadOnly){for(const id of ids){const v=store.get(id);console.log(id,'| old category:',names(v?.result),'|',String(v?.result?.summary||'').slice(0,160));}console.log(`Real run: up to $${(ids.length*0.01).toFixed(2)} for DeepSeek, Gemini free. Add --yes.`);process.exit(0);}
  if(real&&!env.GEMINI_API_KEY?.trim())throw Error('Add GEMINI_API_KEY to the .env file in the Research Agent folder first.');
  // GEMINI_MODEL set for this one command wins over .env, so another model can be tried without changing the setting.
  const models=geminiModels(env,process.env);lines.push('Gemini model: '+models.model+(models.fallbackModel?', or '+models.fallbackModel+' when it is overloaded':''),'');
  const browser=await createBrowserFallback(),native=createWindowsExtraction();
  const watch=real?createVideoWatcher({apiKey:env.GEMINI_API_KEY.trim(),...models,store}):undefined;
  await mkdir(work,{recursive:true});
  for(const id of ids){
    const job=store.get(id);if(!job){console.log(id,'is not in the library.');continue;}
    // A copy already on this computer saves a download. The original file is only read.
    const folder=join(homedir(),'Documents','Personafy-Handoff','references',id),local=(await readdir(folder).catch(()=>[])).find(name=>name.endsWith('.mp4'));
    if(local){await mkdir(join(work,'retained-media',id),{recursive:true});await copyFile(join(folder,local),join(work,'retained-media',id,'input.mp4'));}
    let cost=0;
    const research=createDeepSeekResearch({apiKey:env.DEEPSEEK_API_KEY,approved:true,getProjects:()=>store.activeProjects().map(p=>({...p,profile:null,description:p.description.slice(0,400)})),
      onUsage:async record=>{cost+=record.usage?.estimatedUSD||0;await recordUsage(join(data,'deepseek-usage.jsonl'),record);}});
    try{
      const out=await processVideo({...job},{scratchRoot:join(work,'scratch'),nativeExtract:real?native:undefined,acquireFallback:browser.acquire,...(real?{watchVideo:watch,analyze:research}:{})});
      const n=out.result,e=n.extraction;
      lines.push(`## ${id} (${Math.round(e.durationSeconds||0)} s, sound track: ${e.hasAudio?'yes':'no'})`,`- Caption: ${String(job.title).replace(/\s+/g,' ').slice(0,140)}`,
        `- OLD category: ${names(job.result)}`,`- OLD summary: ${job.result?.summary||'none'}`,
        `- NEW category: ${n.needsReview?'Needs Review ('+n.needsReview.reason+')':n.sorting?n.sorting.category+' ('+n.sorting.confidence+': '+n.sorting.reason+')':names(n)}`,`- NEW summary: ${n.summary||n.analysisFailure||'none'}`,
        ...(n.videoNotes?[`- Gemini saw: ${n.videoNotes.summary}`,`- Speech: ${n.videoNotes.speech.slice(0,200)||'none'}`,`- On-screen text: ${n.videoNotes.onScreenText.join(' / ').slice(0,300)||'none'}`,`- Gemini confidence: ${n.videoNotes.confidence}, model: ${n.videoNotes.model}`]:[]),
        `- Notes: ${e.warnings.join(' ')||'none'}`,`- DeepSeek cost: $${cost.toFixed(5)}`,'');
    }catch(error){lines.push(`## ${id}`,`- Stopped: ${error.message}`,'');if(error.stopBatch)break;}
  }
  const file=join(data,'gemini-trial-result.md');if(real)await writeFile(file,lines.join('\n'));
  console.log(lines.join('\n'));
}catch(error){console.error(error.message);process.exitCode=1;}
finally{store.close();if(real)await rm(join(work),{recursive:true,force:true});}
process.exit();
