import {matchedProjects,projectResultAnchor} from './result-routing.mjs';
import {sentLabel,failedReason,hasDeepSeekResult} from './result-view.mjs';
import {isRecipeResult} from './recipes.mjs';
export function lastRunOutcome(video,{active=false,label,reason,projects=[]}={}){
 if(video?.status==='running')return {status:'Still running',reason:'This post is being processed.'};
 if(video?.sentTo&&video.sentTo.to!=='hidden')return {status:'Done · '+sentLabel(video).toLowerCase().replace('coachlab','CoachLab').replace('personafy','Personafy'),reason:''};
 if(video?.status==='failed')return {status:'Failed',reason:failedReason(video)};
 // This post was fully analyzed; it just holds nothing to learn from. "Skipped" would sound as if nothing was done.
 if(video?.status==='skipped'&&video.result?.skipReason==='visual_reference')return {status:'Done · reference only',reason:video.result.classificationReason||'Analyzed: posing or looks only.'};
 if(video?.status==='skipped')return {status:'Skipped',reason:video.result?.classificationReason||video.result?.extraction?.reason||video.result?.summary||'This post was skipped.'};
 if(video?.result&&(hasDeepSeekResult(video)||video.result.summary?.trim())){const project=matchedProjects(video,projects)[0];return {status:'Done',href:'#'+(project?projectResultAnchor(project.id,video.id):(isRecipeResult(video)?'recipe-':'result-')+encodeURIComponent(video.id))};}
 if(active&&['pending','retry_wait'].includes(video?.status))return {status:'Still running',reason:'Waiting its turn in the current run.'};
 if(video?.status==='needs_analysis'||label==='Failed')return {status:'Failed',reason:reason||'The video was read, but no usable analysis was saved.'};
 return {status:'Skipped',reason:reason||'This post was not processed before the run stopped.'};
}

// The time each step took for one post, in plain words. Steps that did not run are named at the end, so nothing looks forgotten.
const STEPS=[['download','Download'],['pageRead','Page read'],['prepare','Frames'],['gemini','Gemini'],['backup','Backup video AI'],['whisper','Whisper'],['ocr','OCR'],['summary','Summary'],['applyPlans','Apply plans'],['waiting','Waiting']];
export function stepTimes(timings,{provider}={}){
 if(!timings||!Object.keys(timings).length)return '';
 const name=(key,label)=>key==='summary'&&provider==='deepseek'?'DeepSeek summary':label;
 const length=ms=>{const seconds=Math.round(ms/1000);return ms<950?'under 1s':seconds<60?seconds+'s':Math.floor(seconds/60)+'m '+seconds%60+'s';};
 const used=STEPS.filter(([key])=>Number.isFinite(timings[key])&&timings[key]>0).map(([key,label])=>name(key,label)+' '+length(timings[key]));
 // Model requests include time sending inline data. A hit in the notes cache has no request.
 if(timings.geminiAttempts)used.push('Gemini details · '+(timings.geminiInline?'inline media':'file handling '+length(timings.geminiFiles))+' · requests '+timings.geminiAttempts+' in '+length(timings.geminiRequest));
 const unused=STEPS.filter(([key])=>!(timings[key]>0)&&!['prepare','backup'].includes(key)).map(([key,label])=>name(key,label));
 return used.join(' · ')+(unused.length?' · Not used: '+unused.join(', '):'');
}
