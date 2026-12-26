export const ANSWER_KEYS=['what','why','next'];
// The instructions ask DeepSeek for short, plain bullets. A slightly long one, or a word like "API", is still a good answer,
// so it is shown: throwing it away used to hide all three answers on about 1 result in 5.
export function validBullet(value){
 return typeof value==='string'&&value.trim().length>0&&!/[\r\n]/u.test(value)&&value.trim().split(/\s+/u).length<=30;
}
/** Validate, never summarize or truncate model-written bullets. */
export function normalizeAnswers(value){
 if(!value||!ANSWER_KEYS.every(key=>{
  const part=value[key];return part&&Array.isArray(part.bullets)&&part.bullets.length>=1&&part.bullets.length<=5
   &&part.bullets.every(validBullet)&&typeof part.explanation==='string'&&part.explanation.trim()&&part.explanation.length<=5000;
 }))return undefined;
 return Object.fromEntries(ANSWER_KEYS.map(key=>[key,{bullets:[...value[key].bullets],explanation:value[key].explanation}]));
}

export function normalizeRecipe(value){if(!value||typeof value.fullRecipeShown!=='boolean'||!['ingredients','instructions'].every(k=>Array.isArray(value[k])&&value[k].length<=60&&value[k].every(line=>typeof line==='string'&&line.trim()&&line.length<=1000)))return undefined;return {ingredients:[...value.ingredients],instructions:[...value.instructions],fullRecipeShown:value.fullRecipeShown};}
