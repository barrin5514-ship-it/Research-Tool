export function linkOutcome(result){if(result?.added>0)return `Added ${result.added} ${result.added===1?'link':'links'}.`+(result.existing?` ${result.existing} already in your library.`:'');if(result?.existing>0)return result.existing===1?'That link is already in your library. No duplicate was added.':'Those links are already in your library. No duplicates were added.';throw Error('No links were added. Check the Instagram post link and try again.');}
// Old captures sometimes saved the browser error title or the Instagram counters.
// Hide a previously captured error screen in the picker without deleting the saved file.
export function errorPageTitle(title){
 return /^page not found\s*[•·|–-]\s*instagram$/i.test(title?.trim()||'');
}
export function previewTitle(video){
 const title=video.result?.title||video.title;
 if(errorPageTitle(title))return 'Instagram post · '+video.id+' · Link needs review';
 const creator=title?.match(/^[\d.,]+[kmb]? likes?, [\d.,]+[kmb]? comments? - ([a-z0-9._]+) on [a-z]+ \d{1,2}, \d{4}$/i);
 if(creator)return 'Instagram post from @'+creator[1];
 return /^Instagram (?:video|post)$/i.test(title||'')?'Instagram post · '+video.id:title;}
export async function submitLinks({request,links,collection,show,accepted}){show('Adding links…');try{const result=await request({links,collection});const text=linkOutcome(result);const note=await accepted(result)||'';show(text+(note?' '+note:''));return result;}catch(error){const message=error?.message||'';show(/fetch|network|connection/i.test(message)?'The dashboard could not be reached. Try again; an already saved link will not be added twice.':message||'The link could not be added. Try again.');return null;}}
