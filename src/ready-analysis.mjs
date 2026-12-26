import {createHash} from 'node:crypto';
import {lstatSync} from 'node:fs';
import {readFile} from 'node:fs/promises';
import {join} from 'node:path';

// A missing or newly moved file must go back through the downloader's rate limit.
export function retainedInput(root,id){
  if(!/^[a-zA-Z0-9_-]+$/.test(id))return false;
  const folder=join(root,id);
  if(!lstatSync(root,{throwIfNoEntry:false})?.isDirectory())return false;
  if(!lstatSync(folder,{throwIfNoEntry:false})?.isDirectory())return false;
  // slides.json: a slideshow that was already downloaded.
  return ['input.mp4','normalized.webm','slides.json'].some(name=>{
    const file=lstatSync(join(folder,name),{throwIfNoEntry:false});
    return file?.isFile()&&file.size>0&&file.size<=80*1024*1024;
  });
}

// Only reuse a successful answer for this exact evidence and analysis configuration.
export async function analysisFingerprint(input,settings){
  const {job,transcript,ocr,frames=[]}=input;
  const hash=createHash('sha256');
  hash.update(JSON.stringify([1,settings,job.id,job.url,job.title,job.collections,job.researchOverride,transcript,ocr]));
  // A post that now has Gemini's description must not reuse an answer made without it.
  if(input.videoNotes)hash.update(JSON.stringify(input.videoNotes));
  for(const frame of frames){
    input.signal?.throwIfAborted();
    const bytes=await readFile(frame.path);
    hash.update(JSON.stringify([frame.timeSeconds,bytes.length]));
    hash.update(bytes);
  }
  return hash.digest('hex');
}

export function reusableResult(previous,key){
  if(!previous?.summary||previous.analysisFailure||previous.skipReason||previous.analysisKey!==key)return;
  // Old billing, extraction and approval records never become a new charge or action.
  const {usage,autoApplyPlans,extraction,thumbnail,...answer}=previous;
  return {...answer,reused:true};
}
