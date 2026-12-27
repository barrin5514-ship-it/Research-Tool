import {subject} from './library-routing.mjs';
// Where a post belongs outside this tool: CoachLab for fighting and workouts, Personafy for looks and AI-influencer ideas.
import {recommendationProject,isTestFixture} from './result-view.mjs';
export const FIGHT_PROJECT='Martial Arts and Fitness';
// Everything the owner saved in these collections is about fighting or training.
export const FIGHT_COLLECTIONS=new Set(['bjj','counters and combos','workouts']);
const FIGHT_WORDS=/\b(?:bjj|jiu[- ]?jitsu|muay ?thai|kick ?box\w*|box(?:ing|er)|mma|ufc|wrestl\w*|grappl\w*|judo|karate|sparring|takedowns?|uppercuts?|head ?kicks?|martial arts?|work ?outs?|deadlifts?)\b/i;
// A skipped post only holds the words "Skipped: …", and a waiting one is about to get a new answer.
export const analyzed=video=>Boolean(video?.result?.summary?.trim())&&!video.result.skipReason&&!isTestFixture(video)&&!['failed','skipped','running','pending','retry_wait'].includes(video.status);
/** Certain enough to send by itself: filed under Martial Arts, named by the AI, or saved by the owner in a fight collection. */
export function isFightPost(video,projects=[]){
  if(!analyzed(video))return false;
  const project=projects.find(p=>p.name===FIGHT_PROJECT);
  return Boolean(video.result.destinations?.coachlab?.suggested
    ||(project&&(video.result.recommendations||[]).some(r=>r.application?.trim()&&recommendationProject(r,projects)?.id===project.id))
    ||(video.collections||[]).some(name=>FIGHT_COLLECTIONS.has(String(name).trim().toLowerCase())));
}
/** Only words point to fighting, so the owner decides. */
export const looksLikeFight=video=>analyzed(video)&&FIGHT_WORDS.test([video.result.title,video.result.summary].join(' '));
/** One line saying why a post is suggested, or empty when it is not. */
export function suggestionReason(video,kind,projects=[]){
  if(video.sentTo||!video.result)return '';
  if(kind==='coachlab')return isFightPost(video,projects)?video.result.destinations?.coachlab?.reason||'Fighting or workout post.':looksLikeFight(video)?'Mentions fighting or a workout.':'';
  // A recipe or exercise may also look good on camera, but belongs in its own list.
  if(['food','coachlab'].includes(subject(video)))return '';
  const look=video.result.destinations?.personafyReference;
  return look?.suggested&&!isTestFixture(video)?look.reason||'A look to copy.':'';
}
