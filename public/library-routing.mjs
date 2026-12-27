import {collectionExcluded,isReferenceCollection,visualReference} from './result-view.mjs';
import {isRecipeResult} from './recipes.mjs';

// A photo is a format, not a destination. Prefer specific subjects over visual style.
export function subject(video){
  const r=video.result||{};
  const words=[video.title,r.title,r.caption,r.summary,r.videoNotes?.topic,...(video.collections||[])].join(' ');
  if(isRecipeResult(video)||/\b(recipes?|ingredients?|meal ?prep|foodhacks?|easyrecipes?|foodie|cooking|cookbook|baking|food|stir[- ]fry|pasta|brownies?|cheesecake|garlic butter)\b/i.test(words))return 'food';
  if(r.destinations?.coachlab?.suggested||/\b(bjj|boxing|martial arts|muay thai|workouts?|jiu[- ]?jitsu|kickboxing|grappling|deadlifts?|strength training|fitness|sparring|mma)\b/i.test(words))return 'coachlab';
  if(r.destinations?.personafyReference?.suggested||isReferenceCollection(video)||visualReference(video))return 'personafy';
  return '';
}

// Match the Library total, including reference posts that already have a sent copy.
export function excludedPost(video,excluded){
  return isReferenceCollection(video)||(!video.sentTo&&(collectionExcluded(video,excluded)||visualReference(video)||video.status==='skipped'));
}

// A manually filed link stays local and never becomes a generated recommendation.
export function filedUnder(video,files){
  return Object.hasOwn(files,video.id)?files[video.id]:'';
}
