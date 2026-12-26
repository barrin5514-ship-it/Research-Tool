import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import {existsSync} from 'node:fs';
import {transcribeWhisper,WHISPER_BINARY,WHISPER_MODEL} from './whisper.mjs';
const execute=promisify(execFile);
const script=fileURLToPath(new URL('../scripts/windows-extract.ps1',import.meta.url));
export function createWindowsExtraction({run=execute,whisper=run===execute&&existsSync(WHISPER_BINARY)&&existsSync(WHISPER_MODEL)?transcribeWhisper:undefined}={}){
  // paths: one sound file for speech, or every sampled picture for OCR (one Windows program for all of them).
  const extract=async(mode,paths,signal)=>{
    const {stdout}=await run('powershell.exe',[/* This laptop refuses all script files by default. RemoteSigned lets this one program run the tool's own local script; no Windows setting is changed. */'-NoProfile','-NonInteractive','-ExecutionPolicy','RemoteSigned','-File',script,'-Mode',mode,'-InputPath',...paths],{windowsHide:true,timeout:mode==='ocr'?120000:60000,maxBuffer:512000,signal});
    return JSON.parse(stdout.trim().replace(/^\uFEFF/,''));
  };
  return async({audioPath,frames=[],signal})=>{
    // The text is read from the pictures while the speech is being written out. Each part keeps its own time.
    const timings={},warnings=[];
    const timed=async(name,fn)=>{const began=performance.now();try{return await fn();}finally{timings[name]=Math.round(performance.now()-began);}};
    const speech=async()=>{
      let transcript=null;
      if(whisper)try{transcript=await whisper(audioPath,{signal});}catch{signal?.throwIfAborted();warnings.push('Whisper failed; trying installed Windows speech recognition.');}
      if(!transcript)try{transcript=(await extract('speech',[audioPath],signal)).text||null;}catch{signal?.throwIfAborted();warnings.push('Installed Windows speech recognition was unavailable or failed.');}
      return transcript;
    };
    const pictures=async()=>{
      const sample=frames.slice(0,30);
      let items;
      try{items=(await extract('ocr',sample.map(frame=>frame.path),signal)).items;}catch{signal?.throwIfAborted();}
      if(!Array.isArray(items)||items.length!==sample.length){warnings.push('Windows OCR was unavailable or failed.');return [];}
      if(items.some(item=>item?.failed))warnings.push('Windows OCR failed for a sampled frame; remaining frames were still checked.');
      return items.flatMap((item,index)=>item?.text?[{text:item.text,timeSeconds:sample[index].timeSeconds}]:[]);
    };
    const [transcript,ocr]=await Promise.all([audioPath?timed('whisper',speech):null,frames.length?timed('ocr',pictures):[]]);
    return {transcript,ocr,warnings,timings};
  };
}
