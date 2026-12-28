import {dashboardVideos} from './result-view.mjs';
import {subject,excludedPost,filedUnder} from './library-routing.mjs';
import {previewTitle,errorPageTitle} from './add-links.mjs';
import {thumbnailNode} from './thumbnail-view.mjs';

// Keep selections on the current page only. A background refresh must not change a choice.
export function mountLibrary({getState,action,el,open,message,sendCoach}){
 const $=id=>document.getElementById(id);
 const picked=new Set();
 let focused=null;
 let page=0,visible=[],key='',projectKey='',pending=false;
 const size=24;
 const info=text=>{$('organize-note').textContent=text;message(text);};
 function sync(){
   $('organize-count').textContent=picked.size+' selected';
   $('pick-page').checked=!!visible.length&&picked.size===visible.length;
   $('pick-page').indeterminate=picked.size>0&&picked.size<visible.length;
   for(const button of $('organize-tools').querySelectorAll('button'))button.disabled=pending||!picked.size;
 }
 function change(){focused=null;picked.clear();page=0;key='';paint();}
 for(const id of ['library-filter','library-collection','library-search'])$(id).oninput=change;
 $('pick-page').onchange=event=>{
   picked.clear();
   if(event.target.checked)for(const v of visible)picked.add(v.id);
   key='';paint();
 };
 for(const [id,step] of [['library-next',1],['library-prev',-1]])$(id).onclick=()=>{
   picked.clear();page+=step;key='';paint();$('library-browse').scrollIntoView({block:'start'});
 };
 // Every selection surface uses this same confirmation and the same server checks.
 async function run(ids,destination){
   if(!ids.length||pending)return;
   const count=ids.length;
   const state=getState();
   if(count>100)return info('Choose up to 100 posts.');
   let path='/api/library/organize',body={ids,destination,confirmed:true};
   let prompt='';
   if(destination==='trash')prompt='Move '+count+' to recoverable Trash? This leaves external copies alone.';
   if(destination==='personafy'){
     if(count>25)return info('Choose up to 25 posts per Personafy send.');
     path='/api/reference-handoff/send';
     prompt='Send '+count+' to the Personafy media handoff? This may download media. No AI calls.';
   }
   if(destination==='send-coach'){
     if(count>50)return info('Choose up to 50 posts per CoachLab send.');
     path='/api/coachlab/send';body.confirmLinks=true;
     prompt='Send '+count+' to CoachLab? This shares original links and available notes. Unanalyzed posts are labeled as saved links.';
   }
   if(destination==='verify'||destination==='repair'){
     if(count>20)return info('Select up to 20 for each Instagram check.');
     path=destination==='verify'?'/api/posts/verify':'/api/posts/enrich';
     body.repair=destination==='repair';
     // Private posts stay available for a future check.
     if(destination==='verify')prompt='Check '+count+' signed-in links? Only two explicit removal notices move a post to recoverable Trash. Private posts stay in Review.';
   }
   if(destination==='retry'){
     const failed=ids.filter(id=>state.videos.some(v=>v.id===id&&v.status==='failed'));
     if(failed.length!==count)return info('Select failed posts only to retry analysis.');
     path='/api/library/retry';
     prompt='Return '+count+' failed posts to waiting? Exclusions stay in place. No analysis starts now.';
   }
   if(prompt&&!confirm(prompt))return;
   pending=true;sync();
   try{
     // Count confirmed sends one at a time using the same global progress bar.
     const response=destination==='send-coach'?{message:await sendCoach(ids)}:await action(path,body);
     if(destination==='verify'||destination==='repair')$('library-handoff').open=true;
     picked.clear();key='';
     info(response.message||'Selection updated.');
     return true;
   }catch(error){info(error.message);return false;}
   finally{pending=false;paint();}
 }
 $('organize-apply').onclick=()=>run([...picked],$('organize-target').value);
 for(const button of $('organize-tools').querySelectorAll('[data-library-action]'))button.onclick=()=>run([...picked],button.dataset.libraryAction);
 // Keep the destination and collection menus stable while the dashboard polls.
 function options(node,entries){
   const before=node.value;
   node.replaceChildren(...entries.map(([id,label])=>new Option(label,id)));
   if(entries.some(([id])=>id===before))node.value=before;
 }
 function paint(){
   const s=getState();
   if(!s)return;
   const projects=s.projects.filter(p=>p.enabled);
   const files=s.libraryFiles||{},videos=dashboardVideos(s.videos);
   const collections=[...new Set(videos.flatMap(v=>v.collections))].sort();
   const destinations=[['food','Food · Recipes'],['coachlab','CoachLab · local list'],...projects.map(p=>['project:'+p.id,p.name+' · project'])];
   const menus=JSON.stringify([destinations,collections]);
   if(menus!==projectKey){
     projectKey=menus;
     options($('organize-target'),[...destinations,['clear','Remove local filing']]);
     options($('library-collection'),[['','All collections'],...collections.map(n=>[n,n])]);
   }
   const flagged=new Set(s.postChecks.filter(p=>p.state==='review').map(p=>p.id));
   const filter=$('library-filter').value,collection=$('library-collection').value,query=$('library-search').value.trim().toLowerCase();
   const matches=videos.filter(v=>{
     if(focused)return focused.has(v.id);
     if(collection&&!v.collections.includes(collection))return false;
     if(query&&![v.title,v.id,v.result?.summary,...v.collections].join(' ').toLowerCase().includes(query))return false;
     const file=filedUnder(v,files);
     switch(filter){
       // Keep already delivered references out of bulk selections by default.
       case 'excluded':return !v.sentTo&&excludedPost(v,s.excludedCollections);
       case 'all-excluded':return excludedPost(v,s.excludedCollections);
       case 'failed':return v.status==='failed';
       case 'review':return flagged.has(v.id);
       case 'missing':return !v.thumbnailUrl||errorPageTitle(v.title);
       case 'sent':return !!v.sentTo;
       case 'filed':return !!file;
       case 'all':return true;
       default:return (file||subject(v))===filter;
     }
   });
   page=Math.min(Math.max(0,page),Math.max(0,Math.ceil(matches.length/size)-1));
   visible=matches.slice(page*size,page*size+size);
   for(const id of picked)if(!visible.some(v=>v.id===id))picked.delete(id);
   $('library-prev').disabled=!page;$('library-next').disabled=(page+1)*size>=matches.length;
   $('library-page').textContent=matches.length?(page*size+1)+'–'+(page*size+visible.length)+' of '+matches.length:'No matching posts';
   const next=JSON.stringify([menus,s.excludedCollections,visible.map(v=>[v.id,v.updated_at,v.thumbnailUrl,v.status,v.sentTo?.to,flagged.has(v.id),filedUnder(v,files)])]);
   if(next!==key){
     key=next;
     $('library-grid').replaceChildren(...visible.map(v=>{
       const card=el('article',undefined,'shelf-card'),box=el('input'),title=previewTitle(v)||v.id;
       box.type='checkbox';box.checked=picked.has(v.id);box.setAttribute('aria-label','Select '+title);
       box.onchange=()=>{box.checked?picked.add(v.id):picked.delete(v.id);sync();};
       const detail=el('button',title,'shelf-title');detail.title=title;detail.onclick=()=>open(v);
       const file=filedUnder(v,files);
       const tag=file?destinations.find(([id])=>id===file)?.[1]||'Filed':({food:'Food',coachlab:'CoachLab',personafy:'Personafy'})[subject(v)];
       const label=flagged.has(v.id)?'Check link':v.sentTo?.to?'Sent · '+v.sentTo.to:excludedPost(v,s.excludedCollections)?'Excluded':v.status.replaceAll('_',' ');
       const link=el('a','Original ↗');link.href=v.url;link.target='_blank';link.rel='noopener noreferrer';
       const footer=el('div',undefined,'shelf-footer');footer.append(el('span',label),link);
       card.append(box,thumbnailNode(document,errorPageTitle(v.title)?null:v.thumbnailUrl),detail,el('small',tag||v.collections[0]||'Unfiled'),footer);
       return card;
     }));
   }
   sync();
   // Local links also appear at their destinations, without fabricated research or ingredients.
   for(const [id,host] of [['food',$('food-links')],['coachlab',$('fitness-links')],...projects.map(p=>['project:'+p.id,document.getElementById('project-'+p.id)])]){
     if(!host)continue;
     const list=videos.filter(v=>filedUnder(v,files)===id||(!filedUnder(v,files)&&!v.sentTo&&['food','coachlab'].includes(id)&&subject(v)===id));
     let section=host.querySelector('.filed-links');
     if(!list.length){section?.remove();continue;}
     if(!section){section=el('details',undefined,'filed-links');host.append(section);}
     const stamp=JSON.stringify(list.map(v=>[v.id,v.title,v.thumbnailUrl]));
     if(section.dataset.stamp===stamp)continue;
     section.dataset.stamp=stamp;
     section.replaceChildren(el('summary',(id==='food'?'Food posts':id==='coachlab'?'Training posts':'Filed posts')+' ('+list.length+')'),...list.map(v=>{
       const row=el('div',undefined,'filed-row'),a=el('a',previewTitle(v)||v.id);
       a.href=v.url;a.target='_blank';a.rel='noopener noreferrer';
       row.append(thumbnailNode(document,v.thumbnailUrl),a);return row;
     }));
   }
 }
 // The shortlist has its own page selection. Browse returns to the whole library.
 return {paint,run,choose:ids=>{
   if(!ids.length)return info('Select posts first.');
   $('library-browse').hidden=false;
   focused=new Set(ids);page=0;key='';picked.clear();
   $('library-search').value='';$('library-collection').value='';$('library-filter').value='all';
   paint();for(const v of visible)picked.add(v.id);key='';paint();
   $('organize-note').textContent='Selection from another list. Browse returns to all posts.';
   $('library-browse').scrollIntoView({block:'start'});
 },show:filter=>{$('library-filter').value=filter;$('library-search').value='';$('library-collection').value='';change();$('library-browse').scrollIntoView();}};
}
