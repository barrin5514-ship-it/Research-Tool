import {mountLibrary} from './library-board.mjs';
import {mountVisualLayer} from './visual-layer.mjs';
import {mountWishlist} from './wishlist-view.mjs';
import {hasFinishedResult,postDestination,postDetail,runNowState,savedRunState} from './post-view.mjs';
import {submitLinks,previewTitle,errorPageTitle} from './add-links.mjs';
import {displayRoutes,projectVideoIdeas,projectResultAnchor} from './result-routing.mjs';
import {lastRunOutcome,stepTimes} from './last-run.mjs';
import {INPUT_LIMITS,validateImportFile} from './input-limits.mjs';
import {nextBatch,finishedWithoutGemini} from './batch-preview.mjs';
import {switchKey,postJson} from './sync-controls.mjs';
// Status words and the "hide sent" filter for the hand-off list.
import {handoffLabel,filterHandoffs,handoffFilterText,firstTurn,pickable,olderView} from './handoff-view.mjs';
import {thumbnailNode} from './thumbnail-view.mjs';
import {savedRecipes} from './recipes.mjs';
import {mountRecipes} from './recipes-view.mjs';
import {mountDashboard} from './dashboard-view.mjs';
import {mountHeroCore} from './hero-core.mjs';
import {suggestionReason} from './destinations.mjs';
import {progressRows,justSent} from './progress.mjs';
import {sentLabel,isReferenceCollection,collectNewIdeas,answerSections,evidenceLabels,dashboardVideos,isTestFixture,spendingCards,recommendationProject,collectionExcluded,collectionKey,visualReference,researchCounts,libraryView,combinationSources,sameCombinationSources,hasDeepSeekResult,videoStatus,demoCounts,failedReason,projectIdeaBullets,shortSummary} from './result-view.mjs';
let shoppingStorage;try{shoppingStorage=window.localStorage;}catch{}
const renderRecipes=mountRecipes({document,onOpen:source=>{const video=state.videos.find(v=>v.id===source.id);if(video)openFullResult({...video,result:{...video.result,recipe:source.recipe}});},storage:shoppingStorage,copy:text=>navigator.clipboard.writeText(text)});
const moveChoices=new Map();
let resultFilter='all',highlightedLinks=new Set(),selectedPostId=null,singleRunPreview=null;
let state,filter='All',busy=false,visibleLimit=25,skippedLimit=10,openDetails=new Set(),openAnswers=new Set(),openCombined=new Set();
const $=id=>document.getElementById(id);
const el=(tag,text,className)=>{const node=document.createElement(tag);if(text!==undefined)node.textContent=text;if(className)node.className=className;return node;};
// Reconnect on the next poll. A UI error or a missed poll is not a failed transfer.
const unavailableMessage='Reconnecting to Research Agent… Transfer status will refresh automatically.';
let foreground=null;
let missedPolls=0;
function message(text){$('message').textContent=text;}
async function action(path,body={},reload=true){
  if(busy)throw Error('Another change is saving. Try again in a moment.');busy=true;
  // Keep a visible activity indicator for actions without a server-side counter.
  foreground={id:'request',title:path==='/api/coachlab/send'?'Sending to CoachLab':path==='/api/reference-handoff/send'?'Preparing Personafy handoff':'Updating Research Agent',text:'Waiting for confirmation…',percent:null};
  try{renderProgress();const response=await fetch(path,{method:'POST',headers:{'content-type':'application/json','x-research-token':state.csrf},body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw Error(result.error);if(reload)await refresh();return result;}
  catch(e){message(e.message);throw e;}finally{busy=false;foreground=null;renderProgress();}
}
// Share the same local filing, verification and send controls across all lists.
// Keep the opened section close to its navigation instead of below a long grid.
const board=mountLibrary({sendCoach:ids=>sendPosts('coachlab',ids,true),getState:()=>state,action,el,message,open:v=>postTitleLink(v).click()});
for(const button of document.querySelectorAll('#shelf-nav button'))button.onclick=()=>{
 const id=button.dataset.area;
 $('library-browse').hidden=!['library-browse','excluded'].includes(id);
 for(const panel of ['library-settings','library-analysis','library-handoff'])$(panel).open=panel===id||panel==='library-handoff'&&id==='trash-heading';
 if(id==='library-browse'||id==='excluded'){board.show(id==='excluded'?id:'all');return;}
 const target=$(id);
 for(let node=target;node;node=node.parentElement)if(node.tagName==='DETAILS')node.open=true;
 target.scrollIntoView({block:'start'});
};
const projectSelected=new Set();
const projectMessages=new Map();
const personafySelected=new Set();
const researchSelected=new Set();
const personafyReferenceSelected=new Set();
const coachlabSuggestionSelected=new Set();
let destinationMessage='';
let researchMessage='';
let personafyMessage='';
let personafyPickFingerprint='';
// The progress card in the corner. It is updated every second in place, so the bars slide instead of jumping.
let labSend=null;const doneRows=new Map();
function renderProgress(){
  if(!state)return;
  const now=Date.now();for(const [id,row] of doneRows)if(row.until<now)doneRows.delete(id);
  const rows=[...progressRows(state,now,labSend),...(foreground&&!labSend?[foreground]:[]),...doneRows.values()],host=$('live-progress-rows'),seen=new Set();
  $('live-progress').hidden=!rows.length;
  const main=rows.find(row=>!row.done);$('live-progress-summary').textContent=main?(main.percent===null?main.title:main.title+' · '+main.percent+'%'):'Finished';
  for(const row of rows){
    seen.add(row.id);let node=host.querySelector('[data-progress="'+row.id+'"]');
    if(!node){
      node=el('div',undefined,'live-row');node.dataset.progress=row.id;const head=el('div',undefined,'live-head'),bar=el('div',undefined,'progress'),fill=el('span',undefined,'progress-fill');
      bar.setAttribute('role','progressbar');bar.setAttribute('aria-valuemin','0');bar.setAttribute('aria-valuemax','100');bar.append(fill);head.append(el('span',undefined,'live-mark'),el('strong'),el('span',undefined,'live-percent'));node.append(head,el('p',undefined,'small'),bar);
    }
    node.classList.toggle('is-done',Boolean(row.done));node.classList.toggle('is-open-ended',row.percent===null);
    node.querySelector('strong').textContent=row.title.length>70?row.title.slice(0,68)+'…':row.title;node.querySelector('p').textContent=row.text;node.querySelector('.live-percent').textContent=row.percent===null?'':row.percent+'%';
    const bar=node.querySelector('.progress');bar.setAttribute('aria-label',row.title);if(row.percent===null)bar.removeAttribute('aria-valuenow');else bar.setAttribute('aria-valuenow',row.percent);
    node.querySelector('.progress-fill').style.width=(row.percent??100)+'%';
    host.append(node);
  }
  for(const node of [...host.children])if(!seen.has(node.dataset.progress))node.remove();
}
setInterval(renderProgress,1000);
function announceDone(id,title,text){doneRows.set(id,{id,title,text,percent:100,done:true,until:Date.now()+12000});}
// Every send button uses this. CoachLab posts go one at a time, so the bar shows exactly how many are done.
async function sendPosts(kind,ids,confirmLinks=false){
  if(kind==='personafy')return (await action('/api/reference-handoff/send',{ids})).message;
  if(labSend)throw Error('Another send to CoachLab is still running.');
  let sent=0;const problems=new Set();labSend={done:0,total:ids.length};renderProgress();
  try{for(const id of ids){const result=(await action('/api/coachlab/send',{ids:[id],confirmLinks},false)).results[0];if(result.reason)problems.add(result.reason);else sent++;labSend.done++;renderProgress();if(result.status==='failed')break;/* CoachLab is not answering, so the rest would fail too. */}}
  finally{if(labSend.done===labSend.total)announceDone('coach-finished','CoachLab sends checked',sent+' of '+ids.length+' sent');labSend=null;await refresh().catch(()=>{});}
  return 'Sent '+sent+' of '+ids.length+' to CoachLab.'+(problems.size?' Not sent: '+[...problems].join(' '):'');
}
// Sends the ticked posts of one project. The result is always shown, in the page banner and beside the buttons.
async function sendProjectPosts(projectId,kind,ids){
  const personafy=kind==='personafy',turn=firstTurn(ids);
  let text='Choose at least one post first.';
  if(ids.length)try{text=await sendPosts(kind,turn.now)+turn.note;for(const id of turn.now)projectSelected.delete(id);}catch(error){text=error.message;}
  projectMessages.set(projectId,text);message(text);render();
}
// Why a post that was picked for sending is still here.
function sendProblem(video){
  const lab=(state.coachlab?.sends||[]).find(send=>send.video_id===video.id&&send.status==='failed');
  if(lab)return 'Not sent to CoachLab: '+lab.reason;
  const item=(state.referenceHandoff?.items||[]).find(row=>row.code===video.id&&row.status!=='Done'&&row.manual);
  return item?'Not sent to Personafy: '+(item.reason||'no reason was recorded.'):'';
}
function hideButton(video){const hide=el('button','Hide this post','secondary');hide.onclick=event=>{event.stopPropagation();action('/api/sent/hide',{id:video.id}).then(result=>message(result.message)).catch(()=>{});};return hide;}
// Everything that left this tool, newest first, so nothing is ever lost from sight.
function renderSent(){
  const sent=state.videos.filter(v=>v.sentTo&&!isTestFixture(v)&&!isReferenceCollection(v)).sort((a,b)=>(b.sentTo.at||0)-(a.sentTo.at||0));
  $('sent-summary').textContent='Sent posts ('+sent.length+')';
  $('sent-list').replaceChildren(...(sent.length?sent.map(video=>{
    const row=el('article',undefined,'destination-row'),text=el('div',undefined,'destination-row-text'),open=el('a','Open on Instagram','personafy-open');
    open.href=video.url;open.target='_blank';open.rel='noopener noreferrer';
    text.append(el('strong',(video.result?.title||video.title||'Saved post').slice(0,140)),el('span',sentLabel(video)+(video.sentTo.at&&!video.sentTo.pending?' · '+new Date(video.sentTo.at).toLocaleDateString():''),'small'),open);
    row.append(thumbnailNode(document,video.thumbnailUrl),text);
    if(!video.sentTo.pending||video.sentTo.waiting){const back=el('button',video.sentTo.pending?'Cancel':'Bring back','secondary');back.onclick=()=>action('/api/sent/back',{id:video.id}).then(result=>message(result.message)).catch(()=>{});row.append(back);}
    return row;}):[el('p','Nothing has been sent yet.','small')]));
}
const renderWishlist=mountWishlist({document,request:action});
// One small banner, only while the dashboard is open. No emails, texts or pop-ups.
function renderPriceBanner(wishlist){const drops=wishlist?.drops,banner=$('price-banner'),text=$('price-banner-text');if(!drops?.count){banner.hidden=true;text.textContent='';return;}const first=drops.items?.[0];text.textContent='Price dropped on '+drops.count+' Wishlist item'+(drops.count===1?'':'s')+(first?' — '+first.title+' is now '+(first.currency||'')+' '+Number(first.newAmount).toFixed(2):'');banner.hidden=false;}
$('price-banner-dismiss').onclick=()=>action('/api/wishlist/drops/dismiss',{}).then(()=>{$('price-banner').hidden=true;}).catch(()=>{});
let syncFingerprint='';
let syncNowPending=false;
$('sync-now').onclick=async()=>{syncNowPending=true;$('sync-now').disabled=true;$('sync-now-result').textContent='Checking saved posts…';try{const result=await postJson('/api/saved-sync/now',{},{token:state.csrf});$('sync-now-result').textContent=result.message;}catch(error){$('sync-now-result').textContent=error.message;}finally{syncNowPending=false;await refresh().catch(()=>{});renderSavedSync(state.savedSync);}};
$('sync-save').onclick=()=>action('/api/saved-sync/settings',{enabled:$('sync-enabled').checked,frequency:Number($('sync-frequency').value)}).then(()=>message('Auto-sync settings saved.')).catch(()=>{});
function renderSavedSync(value){if(!value)return;$('sync-now').disabled=syncNowPending||busy||value.running||state.queue?.running||state.queue?.active>0||state.batch?.active||state.referenceHandoff?.running||state.wishlist?.running||state.rechecks?.running||state.combining?.running;const fingerprint=JSON.stringify([value.enabled,value.frequency]);if(fingerprint!==syncFingerprint){syncFingerprint=fingerprint;$('sync-enabled').checked=value.enabled;$('sync-frequency').value=String(value.frequency);}$('sync-status').textContent=(value.running?'Checking saved posts. ':value.message+' ')+(value.lastSynced?'Last synced: '+new Date(value.lastSynced).toLocaleString()+' · '+value.newPosts+' new posts.':'Last synced: Never.');$('sync-history').replaceChildren(...(value.logs||[]).map(log=>el('p',new Date(log.at).toLocaleString()+' — '+log.message)));}
function openFullResult(video){const controls=el('div',undefined,'saved-run-controls');if(video.result?.summary){const run=el('button','Run again','secondary'),note=el('p',savedRunState(video,state).note,'small'),feedback=el('p');feedback.setAttribute('role','status');run.disabled=savedRunState(video,state).disabled;run.onclick=()=>runSavedResult(video,run,feedback);const details=el('button','Post details','secondary');details.onclick=()=>{if($('full-result').open)$('full-result').close();selectedPostId=video.id;singleRunPreview=null;location.hash='my-library';showView();renderPostDetail();$('library-post-detail').scrollIntoView({block:'start'});};controls.append(run,details,note,feedback);}$('full-result-content').replaceChildren(controls,card(video,{includeId:false,scope:'dialog'}));if(!$('full-result').open)$('full-result').showModal();}
$('close-full-result').onclick=()=>$('full-result').close();
const renderDashboard=mountDashboard({document,onOpen:video=>openFullResult(video),onNavigate:hash=>{location.hash=hash;}});
mountHeroCore({document});
// Source chips only switch attention between the existing controls; they never call a provider.
const SOURCE_NOTES={instagram:'Instagram links are live. Paste up to three public post or reel links.',url:'Public Instagram URLs only for now. YouTube and Reddit are not connected yet.',document:'Choose saved-post or saved-collection JSON/HTML files from your Instagram export.'};
for(const chip of document.querySelectorAll('.source-chip[data-source]'))chip.addEventListener('click',()=>{if(chip.disabled)return;for(const other of document.querySelectorAll('.source-chip[data-source]'))other.classList.toggle('is-active',other===chip);const kind=chip.dataset.source;if(kind==='document'){const details=document.querySelector('.advanced-import');if(details)details.open=true;$('files').click();}else $('links').focus();const note=$('source-note');if(note)note.textContent=SOURCE_NOTES[kind]||SOURCE_NOTES.instagram;});
$('top-activity').onclick=()=>{location.hash='home';showView();$('activity-body').scrollIntoView({block:'center',behavior:'smooth'});};
$('home-ideas').onclick=()=>{location.hash='ideas';};
const renderVisual=mountVisualLayer({document,onOpen:id=>{const video=state.videos.find(v=>v.id===id);if(video)openFullResult(video);},onCombine:(id,ids)=>previewCombination(state.projects.find(p=>p.id===id),ids)});
const VIEW_LABELS={home:'Home','my-library':'Library','research-results':'Research','project-ideas':'Projects',ideas:'Ideas','idea-map':'Knowledge Web',recipes:'Recipes',wishlist:'Wishlist',settings:'Settings'};
function syncNav(section){for(const link of document.querySelectorAll('[data-nav]')){const active=link.dataset.nav===section;link.classList.toggle('is-active',active);if(active)link.setAttribute('aria-current','page');else link.removeAttribute('aria-current');}const label=$('current-view');if(label)label.textContent=VIEW_LABELS[section]||'Home';document.body.classList.remove('nav-open');$('nav-scrim').hidden=true;$('nav-toggle').setAttribute('aria-expanded','false');}
$('nav-toggle').onclick=()=>{const open=!document.body.classList.contains('nav-open');document.body.classList.toggle('nav-open',open);$('nav-toggle').setAttribute('aria-expanded',String(open));$('nav-scrim').hidden=!open;};
$('nav-scrim').onclick=()=>{document.body.classList.remove('nav-open');$('nav-toggle').setAttribute('aria-expanded','false');$('nav-scrim').hidden=true;};
for(const link of document.querySelectorAll('.app > .sidebar a'))link.addEventListener('click',()=>{document.body.classList.remove('nav-open');$('nav-scrim').hidden=true;$('nav-toggle').setAttribute('aria-expanded','false');});
function showView(){// A broken shared link should still let the owner navigate home.
  let hash='';
  try { hash=decodeURIComponent(location.hash.slice(1)); } catch { hash='home'; }
  const section=!hash||hash==='home'?'home':hash==='idea-map'||hash==='knowledge-web'?'idea-map':['my-library','research-results','project-ideas','ideas','recipes','wishlist','settings'].includes(hash)?hash:hash.startsWith('project-')?'project-ideas':hash.startsWith('recipe-')?'recipes':hash.startsWith('result-')?'research-results':hash==='library-post-detail'?'my-library':'home';for(const node of document.querySelectorAll('.workspace-section'))node.hidden=node.id!==section;syncNav(section);if(hash&&document.getElementById(hash))document.getElementById(hash).scrollIntoView({block:'start'});}
window.addEventListener('hashchange',showView);
// Let keyboard users dismiss the mobile drawer and return to its button.
document.addEventListener('keydown',event=>{
  if(event.key==='Escape'&&document.body.classList.contains('nav-open')){
    $('nav-scrim').click();
    $('nav-toggle').focus();
  }
});
window.matchMedia('(max-width: 940px)').addEventListener('change',()=>$('nav-scrim').click());
function compactResult(video){const tile=el('article',undefined,'compact-result');tile.id='result-'+encodeURIComponent(video.id);const box=document.createElement('input');box.type='checkbox';box.dataset.researchId=video.id;box.setAttribute('aria-label','Select result: '+(video.result?.title||video.title));box.checked=researchSelected.has(video.id);box.onchange=()=>{researchMessage='';box.checked?researchSelected.add(video.id):researchSelected.delete(video.id);syncResearchSelectAll();};const openLink=el('a','Open on Instagram','research-open');openLink.href=video.url;openLink.target='_blank';openLink.rel='noopener noreferrer';const head=el('div',undefined,'research-pick-row');head.append(box,openLink);const open=el('button',undefined,'card-open');open.append(thumbnailNode(document,video.thumbnailUrl),el('h3',video.result?.title||video.title),el('span','New ideas','project-tag'),el('span',videoStatus(video),'pill'),el('p',shortSummary(video)));open.onclick=()=>openFullResult(video);tile.append(head,open);return tile;}
const DESTINATION_LABELS={
  personafy_reference:{key:'personafyReference',list:'personafy-reference-list',send:'send-personafy-references',selected:personafyReferenceSelected,action:'not_reference',sendLabel:'Personafy references'},
  coachlab:{key:'coachlab',list:'coachlab-suggestions-list',send:'send-coachlab-suggestions',selected:coachlabSuggestionSelected,action:'not_coachlab',sendLabel:'CoachLab'},
};
function destinationFeedbackMap(){const map=new Map();for(const row of state.destinationFeedback||[])map.set(row.videoId+':'+row.destination,row.action);return map;}
function destinationSuggestionRows(kind){const decisions=destinationFeedbackMap();return state.videos.filter(video=>!Object.hasOwn(state.libraryFiles||{},video.id)&&!['not_reference','not_coachlab'].includes(decisions.get(video.id+':'+kind))&&suggestionReason(video,kind,state.projects||[]));}
// Called on every tick too: the button used to stay greyed out until something else on the page changed.
function syncDestinationButton(kind){const meta=DESTINATION_LABELS[kind],button=$(meta.send);if(button){button.disabled=!meta.selected.size;button.textContent='Send selected to '+meta.sendLabel+(meta.selected.size?' ('+meta.selected.size+')':'');}}
function renderDestinationSuggestions(){if(!$('destination-suggestions'))return;for(const kind of Object.keys(DESTINATION_LABELS)){const meta=DESTINATION_LABELS[kind],rows=destinationSuggestionRows(kind);const list=$(meta.list);if(!list)continue;if(!rows.length){list.replaceChildren(el('p','No suggestions right now.','small'));}else{list.replaceChildren(...rows.map(video=>{const row=el('article',undefined,'destination-row');const box=document.createElement('input');box.type='checkbox';box.dataset.destination=kind;box.dataset.videoId=video.id;box.checked=meta.selected.has(video.id);box.onchange=()=>{box.checked?meta.selected.add(video.id):meta.selected.delete(video.id);syncDestinationButton(kind);};const open=el('a','Open on Instagram','personafy-open');open.href=video.url;open.target='_blank';open.rel='noopener noreferrer';const dismiss=el('button',kind==='coachlab'?'Not for CoachLab':'Not a reference','secondary destination-dismiss');dismiss.onclick=()=>dismissDestination(kind,video.id);const text=el('div',undefined,'destination-row-text');text.append(el('strong',(video.result?.title||video.title||'Saved post').slice(0,140)),el('span',sendProblem(video)||suggestionReason(video,kind,state.projects||[]),'small'),open);row.append(box,thumbnailNode(document,video.thumbnailUrl),text,dismiss);return row;}));}syncDestinationButton(kind);}
  const statusText=destinationMessage||'Pick posts, then send.'; if($('destination-status'))$('destination-status').textContent=statusText; if($('personafy-reference-status'))$('personafy-reference-status').textContent=statusText; }
async function dismissDestination(kind,videoId){const meta=DESTINATION_LABELS[kind];try{const result=await action('/api/destinations/feedback',{videoId,destination:kind,action:meta.action});meta.selected.delete(videoId);destinationMessage=result.message;render();}catch(error){destinationMessage=error.message;render();}}
async function sendDestination(kind){const meta=DESTINATION_LABELS[kind],ids=[...meta.selected];if(!ids.length){destinationMessage='Choose at least one post first.';render();return;}const turn=firstTurn(ids);try{destinationMessage=await sendPosts(kind==='personafy_reference'?'personafy':'coachlab',turn.now)+turn.note;for(const id of turn.now)meta.selected.delete(id);render();}catch(error){destinationMessage=error.message;render();}}
function syncResearchSelectAll(){const boxes=[...document.querySelectorAll('#results input[data-research-id]')];const all=$('research-select-all');all.checked=boxes.length>0&&boxes.every(box=>box.checked);all.disabled=!boxes.length;$('research-send-status').textContent=researchMessage||(researchSelected.size?researchSelected.size+' selected.':'Pick results, then send.');}
function renderResearchSendTools(){const all=$('research-select-all');if(all)all.onchange=()=>{researchMessage='';const checked=all.checked;for(const box of document.querySelectorAll('#results input[data-research-id]')){box.checked=checked;if(checked)researchSelected.add(box.dataset.researchId);else researchSelected.delete(box.dataset.researchId);}syncResearchSelectAll();};syncResearchSelectAll();}
async function sendResearchTo(kind){const ids=[...researchSelected];if(!ids.length){researchMessage='Choose at least one result first.';syncResearchSelectAll();return;}const label=kind==='personafy'?'Personafy':'CoachLab';$('research-send-status').textContent='Sending to '+label+'…';const turn=firstTurn(ids);try{researchMessage=await sendPosts(kind,turn.now)+turn.note;for(const id of turn.now)researchSelected.delete(id);syncResearchSelectAll();message(researchMessage);}catch(error){researchMessage=error.message;syncResearchSelectAll();}}
async function runSavedResult(video,button,feedback){button.disabled=true;try{const preview=await action('/api/posts/analyze/preview',{id:video.id});if(window.confirm('Run again using saved text and current projects? Estimated DeepSeek cost: $'+preview.estimatedUSD.toFixed(4)+'.')){await action('/api/posts/analyze/confirm',{token:preview.token,confirmed:true});feedback.textContent='Analysis saved. Reopen the result to see the latest answers.';}else feedback.textContent='Cancelled. No paid call made.';}catch(error){feedback.textContent=error.message;}finally{button.disabled=savedRunState(state.videos.find(v=>v.id===video.id)||video,state).disabled;}}
let handoffFingerprint='';
// Select only visible unsent handoffs. The owner can restore them without sending anything.
function updateTrashSelection(){
  const boxes=[...document.querySelectorAll('#reference-handoff-list input[data-trash-id]:not(:disabled)')];
  const count=boxes.filter(box=>box.checked).length;
  const all=$('handoff-select-all');
  all.disabled=!boxes.length;
  all.checked=!!count&&count===boxes.length;
  all.indeterminate=count>0&&count<boxes.length;
  $('handoff-organize-selected').disabled=!count;
  $('handoff-send-selected').disabled=!count;
  $('handoff-send-selected').textContent=count>25?'Send first 25 to Personafy':'Send selected to Personafy';
  $('handoff-trash-selected').disabled=!count;
  $('handoff-trash-selected').textContent=count?'Trash selected ('+count+')':'Trash selected';
}
async function trashHandoffs(ids){
  if(!ids.length||!window.confirm('Move '+ids.length+' unsent post(s) to Trash? This hides them from the library and handoff list. You can restore them later. No files will be deleted.'))return;
  try{
    const result=await action('/api/reference-handoff/trash',{ids,confirmed:true});
    message(result.message);
    $('trash-heading').parentElement.open=true;
  }catch{/* The dashboard already shows the error. */}
}
// A selected retry is manual, even if automatic Personafy sync is off.
const handoffIds=()=>[...document.querySelectorAll('#reference-handoff-list input[data-trash-id]:checked')].map(box=>box.dataset.trashId);
$('handoff-organize-selected').onclick=()=>board.choose(handoffIds());
$('handoff-send-selected').onclick=()=>board.run(handoffIds().slice(0,25),'personafy');
$('handoff-select-all').onchange=event=>{
  for(const box of document.querySelectorAll('#reference-handoff-list input[data-trash-id]'))box.checked=event.target.checked;
  updateTrashSelection();
};
$('handoff-trash-selected').onclick=()=>trashHandoffs([...document.querySelectorAll('#reference-handoff-list input[data-trash-id]:checked')].map(box=>box.dataset.trashId));
// The hand-off switches are redrawn only when their saved values change (owner, 20 Dec 2026).
let handoffSwitchKey=null;
$('reference-handoff-save').onclick=()=>action('/api/reference-handoff/settings',{enabled:$('reference-handoff-enabled').checked,backfill:$('reference-handoff-backfill').checked}).then(()=>message('Reference hand-off setting saved.')).catch(()=>{});
$('reference-handoff-filter').onchange=()=>render();
$('reference-handoff-stop').onclick=()=>action('/api/stop').then(()=>message('Stopping. It can take up to a minute to finish the current step.')).catch(()=>{});
// Older references: the first press shows how many would be sent; only the second press starts.
$('older-references-send').onclick=()=>{$('older-references-confirm').hidden=false;$('older-references-yes').focus();};
$('older-references-no').onclick=()=>{$('older-references-confirm').hidden=true;$('older-references-send').focus();};
$('older-references-yes').onclick=()=>{$('older-references-confirm').hidden=true;action('/api/reference-handoff/older',{confirmed:true}).then(r=>message(r.message)).catch(()=>{});};
$('reference-handoff-retry-all').onclick=()=>action('/api/reference-handoff/retry',{id:'all'}).then(r=>message(r.message)).catch(()=>{});
$('send-personafy-references').onclick=()=>sendDestination('personafy_reference');
$('coachlab-auto').onchange=()=>action('/api/coachlab/settings',{auto:$('coachlab-auto').checked}).then(result=>message(result.message)).catch(()=>{});
$('send-coachlab-suggestions').onclick=()=>sendDestination('coachlab');
$('research-personafy-send').onclick=()=>sendResearchTo('personafy');
$('research-coachlab-send').onclick=()=>sendResearchTo('coachlab');
$('personafy-select-all').onchange=()=>{personafyMessage='';const checked=$('personafy-select-all').checked;for(const box of document.querySelectorAll('#personafy-pick-list input[data-video-id]')){box.checked=checked;if(checked)personafySelected.add(box.dataset.videoId);else personafySelected.delete(box.dataset.videoId);}syncPersonafySelectAll();};
// Limit repairs to the selected posts or the list the user can actually see.
$('verify-posts').onclick=()=>action('/api/posts/verify').then(r=>message(r.message)).catch(e=>message(e.message));
$('personafy-refresh-preview').onclick=()=>action('/api/posts/enrich',{repair:true,ids:[...document.querySelectorAll('#personafy-pick-list input[data-video-id]')].filter(box=>!personafySelected.size||box.checked).map(box=>box.dataset.videoId)}).then(result=>message(result.message)).catch(error=>message(error.message));
$('personafy-load-meta').onclick=()=>action('/api/posts/enrich',{missing:true}).then(result=>message(result.message)).catch(error=>{message(error.message);$('personafy-meta-status').textContent=error.message;});
$('personafy-send-selected').onclick=async()=>{const ids=[...personafySelected];if(!ids.length){personafyMessage='Choose at least one post first.';syncPersonafySelectAll();message(personafyMessage);return;}$('personafy-send-status').textContent='Sending to Personafy…';const turn=firstTurn(ids);try{personafyMessage=await sendPosts('personafy',turn.now)+turn.note;for(const id of turn.now)personafySelected.delete(id);message(personafyMessage);}catch(error){personafyMessage=error.message;message(personafyMessage);}personafyPickFingerprint='';render();};
// Private, archived and trashed posts all support manual restoration.
// Keep the checks list small and remember the page between dashboard refreshes.
let checkPage=0;
$('stop-verification').onclick=()=>action('/api/posts/stop').then(r=>message(r.message)).catch(e=>message(e.message));
function renderPostChecks(){
 const checks=state.postChecks||[];
 const job=state.enrichment||{};
 const pct=job.total?Math.min(100,Math.floor(100*job.done/job.total)):0;
 $('verify-posts').textContent=job.resume&&!job.running?'Resume '+job.resume+' remaining checks':'Check flagged Instagram links';
 $('verification-panel').hidden=!job.verifying;
 $('verification-bar').value=pct;
 $('verification-label').textContent=job.running?(job.stage||'Starting')+' · '+job.done+' of '+job.total+' · '+pct+'% · '+(job.covers||0)+' covers':(job.stopped?job.done+' of '+job.total+' · '+pct+'% · ':'')+job.message;
 $('stop-verification').hidden=!job.running;
 const hidden=['private','archived','trash'];
 $('trash-heading').textContent='Instagram checks · '+checks.filter(x=>x.state==='review').length+' to review · '+hidden.map(key=>key[0].toUpperCase()+key.slice(1)+' ('+checks.filter(x=>x.state===key).length+')').join(' · ');
 const pages=Math.max(1,Math.ceil(checks.length/30));
 checkPage=Math.min(checkPage,pages-1);
 const prev=el('button','Previous'),next=el('button','Next');
 prev.disabled=!checkPage;next.disabled=checkPage>=pages-1;
 prev.onclick=()=>{checkPage--;renderPostChecks();};
 next.onclick=()=>{checkPage++;renderPostChecks();};
 $('post-checks').replaceChildren(prev,' '+(checkPage+1)+' / '+pages+' ',next,...checks.slice(checkPage*30,checkPage*30+30).map(row=>{
   const item=el('p'),link=el('a',row.title+' · '+row.id);
   link.href='https://www.instagram.com/p/'+encodeURIComponent(row.id)+'/';
   link.target='_blank';link.rel='noopener noreferrer';
   item.append(link,' — '+row.state+' ');
   if(row.next)item.append(' · '+row.reason+' · Next check '+new Date(row.next).toLocaleString()+' ');
   if(hidden.includes(row.state)){
     personafySelected.delete(row.id);
     const restore=el('button','Restore');
     restore.onclick=()=>action('/api/posts/restore',{id:row.id}).then(r=>message(r.message)).catch(e=>message(e.message));
     item.append(restore);
   }
   return item;
 }));
}
function renderPersonafyPicker(doneCodes){
 renderPostChecks();
 const videos=pickable(state.videos,{sent:doneCodes,/* Older references have their own button, so they fill at most half of this list. */waiting:(state.referenceHandoff?.waiting||[]).slice(0,30)}).slice(0,60);
 const fingerprint=JSON.stringify(videos.map(video=>[video.id,video.title,video.thumbnailUrl,video.updated_at,video.result?.extraction?.photoOnly]));
 // A screenshot of an Instagram error page is not a preview of the selected post.
 if(fingerprint!==personafyPickFingerprint){personafyPickFingerprint=fingerprint;$('personafy-pick-list').replaceChildren(...videos.map(video=>{const wrap=el('div',undefined,'personafy-pick-wrap');const label=el('label',undefined,'personafy-pick-row');const box=document.createElement('input');box.type='checkbox';box.dataset.videoId=video.id;box.checked=personafySelected.has(video.id);box.onchange=()=>{personafyMessage='';if(box.checked)personafySelected.add(video.id);else personafySelected.delete(video.id);syncPersonafySelectAll();};label.append(box,thumbnailNode(document,errorPageTitle(video.result?.title||video.title)?null:video.thumbnailUrl),el('span',(video.result?.extraction?.photoOnly?'Photo set · ':'')+(previewTitle(video)||'Saved post').slice(0,90)));const open=el('a','Open on Instagram','personafy-open');open.href=video.url;open.target='_blank';open.rel='noopener noreferrer';wrap.append(label,open);return wrap;}));if(!videos.length)$('personafy-pick-list').append(el('p','No other posts are available.','small'));}
 syncPersonafySelectAll();
}
function syncPersonafySelectAll(){const boxes=[...document.querySelectorAll('#personafy-pick-list input[data-video-id]')];const all=$('personafy-select-all');all.checked=boxes.length>0&&boxes.every(box=>box.checked);all.disabled=!boxes.length;for(const box of boxes)box.checked=personafySelected.has(box.dataset.videoId);$('personafy-send-status').textContent=personafyMessage||((personafySelected.size?personafySelected.size+' selected.':'Pick posts, then send.'));const enrichment=state.enrichment||{};$('verify-posts').disabled=$('personafy-refresh-preview').disabled=$('personafy-load-meta').disabled=Boolean(enrichment.running);$('personafy-meta-status').textContent=enrichment.running?'Loading '+(enrichment.done||0)+' of '+(enrichment.total||'…')+'…':(enrichment.stopped||enrichment.message||'');}
// One list for every hand-off. Each row shows its status word, the reason, and when it was last tried.
function renderReferenceHandoff(value){
 if(!value)return;
 const items=value.items||[],filter=$('reference-handoff-filter').value;
 const fingerprint=JSON.stringify([value.enabled,Boolean(value.backfill),value.running,filter,items,items.map(item=>state.videos.find(v=>v.id===item.code)?.thumbnailUrl)]);
 if(fingerprint!==handoffFingerprint){
  handoffFingerprint=fingerprint;
  if(switchKey(value)!==handoffSwitchKey){handoffSwitchKey=switchKey(value);$('reference-handoff-enabled').checked=value.enabled;$('reference-handoff-backfill').checked=Boolean(value.backfill);}
  const shown=filterHandoffs(items,filter);
  $('reference-handoff-list').replaceChildren(...shown.map(item=>{
   const row=el('article',undefined,'reference-handoff-row');
   const video=state.videos.find(v=>v.id===item.code);
   if(video)row.append(thumbnailNode(document,video.thumbnailUrl));
   // A closed session leaves a waiting record on disk, but no send running.
   const paused=!value.running&&item.status!=='Done'&&['Waiting for its turn.','The hand-off is being prepared.'].includes(item.reason);
   const label=paused?'Paused':handoffLabel(item,value.running);
   row.append(el('strong',label,'handoff-badge handoff-'+label.toLowerCase().replace(' ','-')));
   const link=el('a',video?.result?.title||video?.title||item.caption||item.code);
   link.href=item.url;link.target='_blank';link.rel='noopener noreferrer';
   const open=el('a','Open on Instagram','personafy-open');
   open.href=item.url;open.target='_blank';open.rel='noopener noreferrer';
   row.append(link,open);
   const when=item.status==='Done'?(item.savedAt?'Sent '+new Date(item.savedAt).toLocaleString():'Sent'):(item.lastAttempt?'Last tried '+new Date(item.lastAttempt).toLocaleString():'Not tried yet');
   // An old redirect is not proof of deletion. Explain what each choice does.
   const reason=paused?'Send was interrupted. Select this post to resume.':/Instagram redirected this link/i.test(item.reason||'')
     ? 'Instagram redirected this link. Removal is unconfirmed. Retry later or move it to Trash to hide it.'
     : item.reason||'No reason was recorded.';
   row.append(el('p',item.status==='Done'?'Files are in the hand-off folder.':reason,'small'),el('p',item.code+' \u00b7 '+when,'small'));
   if(item.status!=='Done'){
    const retry=el('button',paused?'Resume':'Retry','secondary');
    if(!video)retry.dataset.referenceRetry=item.code;
    retry.disabled=Boolean(value.running);
    retry.onclick=()=>video?board.run([item.code],'personafy'):action('/api/reference-handoff/retry',{id:item.code}).then(r=>message(r.message)).catch(()=>{});
    row.append(retry);
    // A redirect alone does not prove removal. Only the owner's confirmation moves it.
    {
      // Keep the controls visible while sending so the owner knows where to find them.
      const box=document.createElement('input');
      box.disabled=Boolean(value.running);
      box.type='checkbox';box.dataset.trashId=item.code;
      box.setAttribute('aria-label','Select handoff '+item.code);
      box.onchange=updateTrashSelection;
      row.prepend(box);
      const trash=el('button','Move to Trash','secondary');
      trash.disabled=Boolean(value.running);
      trash.type='button';trash.onclick=()=>trashHandoffs([item.code]);
      row.append(trash);
    }
   }
   return row;
  }));
  if(!shown.length)$('reference-handoff-list').append(el('p',items.length?'No posts match this view.':'Nothing has been handed off yet.','small'));
  $('reference-handoff-count').textContent=handoffFilterText(items,filter);
  updateTrashSelection();
 }
 // Preview and verification changes can arrive while the handoff records stay the same.
 renderPersonafyPicker(new Set(items.filter(item=>item.status==='Done').map(item=>item.code)));
 // The handoff folder is a staging area. A playable independent copy is a separate milestone.
 const receipts=state.copyReceipts;
 $('reference-handoff-folder').textContent=receipts?receipts.posts+' verified in Personafy · '+(receipts.bytes/1048576).toFixed(1)+' MB of duplicate downloads released':value.root;
 $('reference-handoff-folder').title=value.root;
 // The progress or result message comes first, so it is clear whether anything is happening.
 $('reference-handoff-status').textContent=value.message+' Sent: '+value.sent+', Failed: '+value.failed+', Incomplete: '+value.incomplete+' \u00b7 Last Instagram sync: '+(value.lastSynced?new Date(value.lastSynced).toLocaleString():'Never')+'.';
 const busyElsewhere=state.queue.running||state.queue.active>0||state.rechecks?.running||state.combining?.running||state.savedSync?.running;
 const disabled=!value.enabled||value.running||busyElsewhere;
 // When the hand-off is off, say so and say why, instead of leaving only an empty tick box.
 $('reference-handoff-off').hidden=value.enabled;$('reference-handoff-off').textContent=value.enabled?'':'The automatic hand-off is off. Why: '+value.offReason;
 const older=olderView(value.older,{running:value.running,busy:busyElsewhere});
 $('older-references-count').textContent=older.text;$('older-references-question').textContent=older.confirm;
 $('older-references-send').disabled=$('older-references-yes').disabled=older.disabled;if(older.disabled)$('older-references-confirm').hidden=true;
 // Say why Retry is greyed out instead of leaving a dead button.
 $('reference-handoff-hint').textContent=value.running?'Sending now. Retry and Trash are available when sending finishes.':!value.enabled?'Automatic sends are off. Select posts to send manually.':busyElsewhere?'Retry is off while other work is running.':'';
 for(const retry of document.querySelectorAll('[data-reference-retry]'))retry.disabled=disabled;
 $('reference-handoff-retry-all').disabled=disabled||!items.some(r=>r.status!=='Done');
 $('reference-handoff-stop').disabled=!value.running;
 syncPersonafySelectAll();
}
function renderPostDetail(){const video=state.videos.find(v=>v.id===selectedPostId),panel=$('library-post-detail');panel.hidden=!video;if(!video)return;const detail=postDetail(video);$('post-detail-heading').textContent=detail.title;$('post-detail-facts').replaceChildren(...[['Collection',detail.collection],['Status',detail.status]].flatMap(([label,value])=>[el('dt',label),el('dd',value)]));$('post-detail-original').href=detail.url;const finished=hasFinishedResult(video),run=finished?savedRunState(video,state):runNowState(video,state);$('post-run-controls').hidden=!finished&&!['pending','retry_wait','running'].includes(video.status);$('run-post-now').textContent=finished?'Run again':'Run now';$('run-post-now').disabled=run.disabled||busy;$('post-run-note').textContent=run.note;$('single-run-confirm').hidden=!singleRunPreview||singleRunPreview.id!==video.id;$('confirm-post-run').disabled=run.disabled||busy;if(singleRunPreview?.id===video.id){$('single-run-estimate').textContent='Analyze this post only? '+(singleRunPreview.estimatedUSD?'Estimated DeepSeek cost: about $'+singleRunPreview.estimatedUSD.toFixed(4)+'.':'Free, on this computer.');$('single-run-cost-note').textContent=singleRunPreview.note;}}
function postTitleLink(video,title){const link=el('a',title||postDetail(video).title,'post-title-link');const destination=postDestination(video,state.projects||[],state.excludedCollections||[]);link.href=destination.href;link.onclick=event=>{if(destination.type==='detail'){event.preventDefault();if(selectedPostId!==video.id){singleRunPreview=null;$('post-run-status').textContent='';}selectedPostId=video.id;renderPostDetail();$('library-post-detail').focus({preventScroll:true});$('library-post-detail').scrollIntoView({block:'start'});}else{if(!document.getElementById(destination.href.slice(1))){resultFilter='all';$('research-filter').value='all';visibleLimit=state.videos.length;render();}if(!document.getElementById(destination.href.slice(1))){event.preventDefault();selectedPostId=video.id;renderPostDetail();$('library-post-detail').scrollIntoView({block:'start'});}}};return link;}
$('close-post-detail').onclick=()=>{selectedPostId=null;singleRunPreview=null;renderPostDetail();};
$('run-post-now').onclick=()=>{const finished=hasFinishedResult(state.videos.find(v=>v.id===selectedPostId));return action(finished?'/api/posts/analyze/preview':'/api/posts/run/preview',{id:selectedPostId}).then(preview=>{singleRunPreview={...preview,id:selectedPostId,saved:finished,note:preview.note||(finished?'Uses saved text and current projects. No download.':'')};renderPostDetail();}).catch(error=>{$('post-run-status').textContent=error.message;});};
$('cancel-post-run').onclick=()=>{singleRunPreview=null;renderPostDetail();};
$('confirm-post-run').onclick=()=>{if(!singleRunPreview)return;const saved=singleRunPreview.saved;action(singleRunPreview.saved?'/api/posts/analyze/confirm':'/api/posts/run/confirm',{token:singleRunPreview.token,confirmed:true}).then(()=>{singleRunPreview=null;$('post-run-status').textContent=saved?'Analysis saved. Open the result to read the latest notes.':'Run requested for this post only. Its status updates here.';renderPostDetail();}).catch(error=>{$('post-run-status').textContent=error.message;});};
// Ignore older responses and keep the current controls intact when nothing changed.
let refreshId=0,lastSnapshot='',batchPending=false,polling=false;
async function refresh(force=true){
  const request=++refreshId;
  const response=await fetch('/api/state');
  if(!response.ok)throw Error('Dashboard connection failed');
  const snapshot=await response.text();
  if(request!==refreshId)return;
  if($('message').textContent===unavailableMessage)message('');
  if(!force&&snapshot===lastSnapshot&&!state.videos.some(v=>v.status==='retry_wait'))return;
  const previous=state;
  const wasSending=state?.referenceHandoff?.running,wasAnalyzing=state?.queue?.running||state?.queue?.active>0,before=state?.videos;
  state=JSON.parse(snapshot);
  // A stopped or interrupted run must never get a false success bar.
  for(const [key,title] of [['cleanup','Storage check'],['enrichment','Instagram check'],['rechecks','Recheck'],['wishlist','Price check'],['applying','Plan'],['savedSync','Saved sync'],['combining','Combined ideas']]){
    const job=state[key];
    if(previous?.[key]?.running&&job&&!job.running&&!job.stopped&&!job.error&&!job.paused&&(!job.total||job.done>=job.total))
      announceDone(key+'-finished',title+' finished',job.total?job.total+' checked':'Complete');
  }
  if(previous?.queue?.prepareOnly&&wasAnalyzing&&!state.queue.running&&!state.queue.active&&!state.queue.stopReason)announceDone('prepared','Preparation finished',state.queue.readyCount+' ready');
  for(const video of justSent(before,state.videos))announceDone('sent-'+video.id,sentLabel(video),video.result?.title||video.title||video.id);
  if(wasAnalyzing&&!state.queue.stopReason&&!state.queue.prepareOnly&&!state.queue.running&&!state.queue.active)announceDone('batch-done','Analysis finished',(state.queue.done||0)+' of '+(state.queue.batchSize||0)+' posts done');
  // When a Personafy send ends, every "Sending…" line is replaced by how it went.
  if(wasSending&&!state.referenceHandoff?.running){
    const result=state.referenceHandoff.message,old=text=>/^(Sending|Added|\d+ posts? will go)/.test(text||'')?result:text;
    if(/finished/i.test(result)&&!/stopped/i.test(result))announceDone('handoff-finished','Personafy handoff finished',result);
    $('organize-note').textContent=old($('organize-note').textContent);
    message(old($('message').textContent));destinationMessage=old(destinationMessage);researchMessage=old(researchMessage);
    for(const [id,text] of projectMessages)projectMessages.set(id,old(text));
  }
  // A post leaves the lists as soon as it is picked for Personafy. If the copy fails, it comes back with the reason.
  const onTheWay=new Set(state.referenceHandoff?.sending||[]);
  for(const video of state.videos)if(!video.sentTo&&onTheWay.has(video.id))video.sentTo={to:'Personafy',pending:true,waiting:state.referenceHandoff.queued?.includes(video.id)};
  render();renderProgress();
  lastSnapshot=snapshot;
}
function render(){
  renderReferenceHandoff(state.referenceHandoff);renderSavedSync(state.savedSync);renderWishlist(state.wishlist,{braveConfigured:state.braveConfigured!==false});renderPriceBanner(state.wishlist);renderVisual(state);
  renderPostDetail();
  openDetails=new Set([...document.querySelectorAll('.result-details[open]')].map(node=>node.dataset.videoId));
  openAnswers=new Set([...document.querySelectorAll('[data-answer-details]:not([hidden])')].map(node=>node.dataset.videoId));
  openCombined=new Set([...document.querySelectorAll('[data-combined-detail][open]')].map(node=>node.dataset.combinedDetail));
  const browser=state.instagramBrowser;
  // When the capture helpers cannot load, show the server's plain explanation.
  $('instagram-status').textContent=!browser?.available?(browser?.error||'Browser capture unavailable'):browser.windowOpen?'Sign-in browser is open. Close it before processing.':browser.ownerConfirmed?'Sign-in confirmed by you; access will be checked during capture.':'Instagram is not connected. Public capture will be attempted first.';
  $('instagram-connect').disabled=!browser?.available||state.queue.active>0;
  $('instagram-confirm').disabled=!browser?.available||state.queue.active>0;
  // Include saved posts regardless of whether the analysis queue excludes them.
  const videos=dashboardVideos(state.videos),excluded=state.excludedCollections||[];
  renderExclusions(videos,excluded);renderSkipped(videos,excluded);renderRecipes(videos,excluded);$('recipe-results-link').textContent='Recipes are in the Recipes tab ('+savedRecipes(videos,excluded).length+')';
  const projects=state.projects||[],routes=displayRoutes(state.videos,projects,excluded);
  renderSent();$('coachlab-auto').checked=state.coachlab?.auto!==false;$('coachlab-auto').disabled=!state.coachlab?.configured;$('coachlab-auto-note').textContent=state.coachlab?.configured?'':'CoachLab is not connected: add its address and key to the .env file, then restart.';
  renderProjects(projects,routes.matched,state.coachlab);board.paint();$('project-results-link').textContent='Videos matched to a project are in Project ideas ('+routes.matched.length+')';
  const ideas=collectNewIdeas(routes.research.filter(v=>v.status!=='skipped'&&v.status!=='failed'),projects);
  const uniqueIdeas=[...new Map(ideas.map(idea=>[idea.video.id,idea])).values()];
  $('new-ideas').replaceChildren(...(uniqueIdeas.length?uniqueIdeas.map(({video})=>{const item=el('article',undefined,'idea');const heading=el('h3');const title=el('button',video.result?.title||video.title,'card-title');title.onclick=()=>openFullResult(video);heading.append(title);item.append(heading,thumbnailNode(document,video.thumbnailUrl),el('p',shortSummary(video),'result-summary'));
   const more=el('details');more.dataset.combinedDetail='new:'+video.id;more.open=openCombined.has(more.dataset.combinedDetail);more.append(el('summary','Give me more'),card(video,{includeId:false,scope:'new'}));item.append(more);
   const run=el('button','Run again','secondary');run.disabled=savedRunState(video,state).disabled;const feedback=el('p');feedback.setAttribute('role','status');run.onclick=()=>runSavedResult(video,run,feedback);
   const select=el('select');select.setAttribute('aria-label','Move to project: '+(video.result.title||video.title));select.append(new Option('Choose a project',''));for(const project of projects)select.append(new Option(project.name,project.id));select.value=moveChoices.get(video.id)||'';select.onchange=()=>moveChoices.set(video.id,select.value);const move=el('button','Move to project','secondary');move.onclick=()=>action('/api/posts/move',{id:video.id,projectId:select.value}).then(()=>message('Project choice saved. No paid call.')).catch(()=>{});item.append(run,select,move,feedback);return item;}):[el('p','No unmatched ideas have been identified yet.','small')]));
  $('api-usage').replaceChildren(...(state.deepseekUsage||[]).filter(call=>!state.videos.some(video=>video.id===call.videoId&&isTestFixture(video))).map(call=>el('p',`DeepSeek ${call.videoId||'call'}: ${call.usage?`${call.usage.inputTokens} input + ${call.usage.outputTokens} output tokens · estimated $${call.usage.estimatedUSD.toFixed(6)} USD`:'usage/cost unavailable'} · ${call.at}`)));
  const totals=demoCounts(state.videos,excluded);$('exclusion-totals').textContent=`${totals.excluded} posts excluded · ${totals.left} left to do`;
  const counts=[['Discovered',totals.discovered,'All saved posts in your library.'],['Sent',totals.sent,'Finished here: sent to Personafy or CoachLab.'],['Excluded',totals.excluded,'Collections and visual references set aside.'],['Left to do',totals.left,'Not started or waiting for a summary.'],['Summary ready',totals.summary,'DeepSeek notes saved; claims not checked.'],['Failed',totals.failed,'Posts that could not be read.']];
  const cleanup=state.mediaCleanup||{posts:0,bytes:0};$('media-freed').textContent=cleanup.posts?'Disk space freed: '+(cleanup.bytes/1048576).toFixed(1)+' MB from '+cleanup.posts+' analyzed post'+(cleanup.posts===1?'':'s')+'.':'Disk space freed: none yet.';
  $('stats').replaceChildren(...counts.map(([label,value,explanation])=>{const box=el('div',undefined,'stat');box.append(el('strong',String(value)),el('span',label),el('p',explanation,'count-explanation'));return box;}));
  // Move a selection into the shared shelf to choose any project or Trash.
  for(const [id,selection] of [['send-personafy-references',personafyReferenceSelected],['personafy-send-selected',personafySelected]]){
    if($(id+'-organize'))continue;
    const organize=el('button','Organize selected','secondary');
    organize.id=id+'-organize';organize.onclick=()=>board.choose([...selection]);$(id).after(organize);
  }
  const library=libraryView(videos,excluded),names=library.names,toDoVideos=library.videos.filter(v=>!hasDeepSeekResult(v)||['pending','retry_wait','running'].includes(v.status));if(!names.includes(filter))filter='All';
  const matches=(x,name)=>name==='All'||(name==='Unassigned'?x.collections.length===0:x.collections.includes(name));
  $('collections').replaceChildren(...names.map(name=>{const button=el('button',undefined,name===filter?'selected':'');button.append(el('span',name),el('span',String(toDoVideos.filter(x=>matches(x,name)).length)));button.onclick=()=>{filter=name;render();};return button;}));
  const q=state.queue;
  // Polling should preserve the scroll position and native multi-select focus.
  const collectionPicker=$('batch-collection');
  const batchNames=names.filter(name=>name==='All'||!excluded.some(item=>collectionKey(item)===collectionKey(name)));
  const chosen=[...collectionPicker.selectedOptions].map(o=>o.value);
  if(JSON.stringify([...collectionPicker.options].map(o=>o.value))!==JSON.stringify(batchNames)){
    const scroll=collectionPicker.scrollTop;
    collectionPicker.replaceChildren(...batchNames.map(name=>new Option(name,name,false,chosen.includes(name))));
    collectionPicker.scrollTop=scroll;
  }
  if(!collectionPicker.selectedOptions.length&&collectionPicker.options.length)collectionPicker.options[0].selected=true;
  collectionPicker.dataset.previous=JSON.stringify([...collectionPicker.selectedOptions].map(o=>o.value));
  if(state.researchProvider==='local')$('batch-help').textContent=$('analysis-engine').value!=='local'
    ?'Review the marked posts, data sharing and maximum cost before approving DeepSeek.'
    :'Ready files can run two at a time. Unchanged analyses are reused unless you choose reanalysis.';
  const local=state.researchProvider==='local';
  $('analysis-options').hidden=!local;
  // The two paid choices can be picked only when this session has a DeepSeek key.
  if(!state.splitAvailable)$('analysis-engine').value='local';
  $('analysis-options').disabled=batchPending||q.running||q.active>0;
  for(const option of $('analysis-engine').options)option.disabled=option.value!=='local'&&!state.splitAvailable;
  const engine=$('analysis-engine').value,goesToDeepSeek=index=>engine==='all'||engine==='alternate'&&index%2===1;
  $('split-description').textContent=state.splitAvailable?'Local by default. DeepSeek gets the text and source link of each marked post, after you confirm the price. Limit $0.01 per marked post.'+(state.geminiReady?' Gemini looks at each marked video or slideshow first (free). When Gemini is busy or used up for today, a video AI on this computer does it instead.':' Gemini is off, so a video AI on this computer looks at each marked post.'):'DeepSeek is off because the tool was started without it. Close the tool and start it with Research Online to use DeepSeek.';
  const retry=local&&$('failed-only').checked;
  // Re-sorting needs Gemini and is always the owner's own choice.
  if(!state.geminiReady)$('resort-finished').checked=false;
  $('resort-finished').disabled=!state.geminiReady;
  const candidates=local&&$('resort-finished').checked?finishedWithoutGemini(state.videos).map(v=>({...v,status:'pending',available_at:0})):retry?state.videos.filter(v=>v.status==='failed').map(v=>({...v,status:'pending',available_at:0})):state.videos;
  const preview=nextBatch(candidates,{size:Number($('batch-size').value),collection:[...collectionPicker.selectedOptions].map(o=>o.value),excluded});
  const previewScroll=$('batch-preview').scrollTop;
  $('batch-preview').replaceChildren(...preview.map((video,index)=>{const row=el('li');if(local&&goesToDeepSeek(index))row.append(el('strong','DeepSeek · paid '));
  // Grid covers are ready before analysis. Pair them with the same title as the waiting list.
  if(video.thumbnailUrl)row.append(thumbnailNode(document,video.thumbnailUrl));
  // Mark only the exact posts that completed the preparation pass.
  if(q.prepareOnly&&q.preparedIds?.includes(video.id))row.append(el('strong','Media ready · '));
  if(q.prepareOnly&&q.unpreparedIds?.includes(video.id))row.append(el('strong','Media unavailable · '));
  row.dataset.videoId=video.id;row.classList.toggle('just-added-link',highlightedLinks.has(video.id));row.append(postTitleLink(video,previewTitle(video)),el('span',video.collections.join(' · ')||'Unassigned','small'));const source=el('a','Original post');source.href=video.url;source.target='_blank';source.rel='noopener noreferrer';row.append(source);return row;}));
  $('batch-preview').scrollTop=previewScroll;
  $('batch-preview-count').textContent=preview.length+' posts in the next batch'+(q.running||q.active?' — updates as the current run finishes.':'.');
  if(!preview.length)$('batch-preview').append(el('li','No posts are ready in these collections.'));

  const batch=state.batch,posts=q.prepareOnly?[]:batch?.posts||[],batchIds=new Set(posts.map(p=>p.id));const batchState=q.running?'Working':q.active?'Finishing current post':'Ready';
  const costText=batch?.unknownUsage?'cost not known yet':batch?.costUSD>0&&batch.costUSD<0.001?'less than $0.001':'about $'+(batch?.costUSD||0).toFixed(3);

  const progress=`${batchState} · ${batch?.done??q.done??0} of ${batch?.total??q.batchSize??0} done · ${costText}`;
  // Preparation time stays separate so it cannot make analysis look artificially fast.
  const seconds=ms=>(ms/1000).toFixed(1)+' s';
  const previous=q.lastPreparation;
  const prepTime=previous?' · Last preparation '+previous.ready+'/'+previous.total+' ready in '+seconds(previous.elapsedMs):'';
  $('prepare-media').disabled=batchPending||q.running||q.active>0||!preview.length||state.enrichment?.running||state.savedSync?.running||state.referenceHandoff?.running||state.rechecks?.running||state.combining?.running||state.applying?.running;
  $('prepare-media').hidden=state.researchProvider!=='deepseek';
  $('batch-progress').textContent=q.prepareOnly?
    (q.running?'Preparing media':q.active?'Finishing download':'Preparation ended')+' · '+q.readyCount+' of '+q.batchSize+' ready · '+seconds(q.elapsedMs)+' · No AI calls':
    progress+prepTime+(q.elapsedMs?' · Batch time '+seconds(q.elapsedMs):'')+(q.running?' · about '+Math.max(1,Math.ceil(q.estimatedSecondsLeft/60))+' min left':'');
  $('batch-posts').replaceChildren(...posts.map(post=>{const video=state.videos.find(v=>v.id===post.id),outcome=lastRunOutcome(video,{active:batch?.active||q.running||q.active>0,label:post.label,reason:post.reason,projects:state.projects||[]}),row=el('li',undefined,'last-run-row');if(video)row.append(thumbnailNode(document,video.thumbnailUrl));row.append(video?postTitleLink(video,post.title.length>140?post.title.slice(0,137)+'…':post.title):el('strong',post.title),el('span',post.collections.join(' · ')||'Unassigned','small'));const status=el('div',undefined,'last-run-outcome');status.append(el('strong',video?.result?.reused&&outcome.status==='Done'?'Done · reused':outcome.status));if(outcome.href){const link=el('a','View result');link.href=outcome.href;link.onclick=()=>{resultFilter='all';$('research-filter').value='all';visibleLimit=state.videos.length;render();requestAnimationFrame(()=>document.getElementById(outcome.href.slice(1))?.scrollIntoView({block:'start'}));};status.append(link);}row.append(status);if(outcome.reason)row.append(el('p',outcome.reason,'small'));
   // How long each step took for this post.
   const times=stepTimes(post.timings,{provider:video?.result?.provenance?.provider});if(times)row.append(el('p','Time per step: '+times,'small step-times'));return row;}));
  if(!posts.length)$('batch-posts').append(el('li',q.prepareOnly?'Check the next batch preview for prepared media.':'Choose a collection and start a batch to see its posts.','small'));
  $('pause').disabled=!q.running&&!q.active&&!state.rechecks?.running;
  const money=spendingCards(state.spending,state.balance);
  $('spending-tracker').textContent=money.spent;$('spending-tiny').hidden=!money.tiny;
  $('spending-count').textContent=totals.summary+' videos with saved summaries';$('spending-extra').textContent=(state.spending?.calls||0)+' recorded calls. '+money.extra;
  $('deepseek-balance').textContent=money.balance;$('balance-updated').textContent=money.updated;$('balance-extra').textContent=money.balanceExtra;

  for(const id of ['batch-size','batch-collection'])$(id).disabled=batchPending||q.running||q.active>0;
  $('queue-state').textContent=q.stopReason||'Downloads stay paced. Ready files can run alongside another post.';
  $('start').disabled=batchPending||q.running||q.active>0||state.rechecks?.running||state.combining?.running||state.applying?.running;
  $('combine-status').textContent=state.combining?.running?'Combining saved ideas for '+state.combining.project+'…':state.combining?.error||'';
  $('recheck-status').textContent=state.rechecks?.running?`Re-checking ${state.rechecks.project}: ${state.rechecks.done} of ${state.rechecks.total} done · estimated spend USD ${state.rechecks.costUSD.toFixed(6)}`:state.rechecks?.error||'';
  const selected=toDoVideos.filter(x=>matches(x,filter)).sort((a,b)=>Boolean(b.result)-Boolean(a.result));
  // Pending posts can already have a cover from Saved, before a research result exists.
  $('library-items').replaceChildren(...selected.slice(0,visibleLimit).map(video=>{const row=el('article',undefined,'library-row'+(batchIds.has(video.id)?' batch-picked':''));const title=previewTitle(video)||'Saved post';
    const heading=el('div',undefined,'library-heading');
    heading.append(thumbnailNode(document,video.thumbnailUrl));
    heading.append(postTitleLink(video,title.length>130?title.slice(0,127)+'…':title));
    row.append(heading,el('span',videoStatus(video),'pill'));const link=el('a','Original post');link.href=video.url;link.target='_blank';link.rel='noopener noreferrer';row.append(link);if(video.status==='failed'){row.append(el('p',failedReason(video),'small'));const retry=el('button','Try again','secondary');retry.onclick=()=>action('/api/retry',{id:video.id}).catch(()=>{});row.append(retry);}if(collectionExcluded(video,excluded))row.append(el('span','Excluded collection','pill'));if(visualReference(video))row.append(el('span','Skipped: visual reference','pill'));if(video.septemberOnly)row.append(el('span','September export only','pill'));return row;}));
  if(!selected.length)$('library-items').append(el('p','No posts left to do in this collection. Finished notes are in Research results.'));
  if(selected.length>visibleLimit){const more=el('button',`Show 25 more (${selected.length-visibleLimit} remaining)`,'secondary');more.onclick=()=>{visibleLimit+=25;render();};$('library-items').append(more);}
  const researched=routes.research.filter(x=>resultFilter==='needs-review'?x.result?.needsReview:resultFilter!=='just-finished'||batchIds.has(x.id));
  $('results').replaceChildren(...researched.slice(0,visibleLimit).map(compactResult));
  renderResearchSendTools();
  renderDestinationSuggestions();
  if(!researched.length)$('results').append(el('div',resultFilter==='needs-review'?'Nothing needs review.':resultFilter==='just-finished'?'No results from the latest batch yet.':'No research results yet.','empty'));
  if(researched.length>visibleLimit){const more=el('button','Show more results','secondary');more.onclick=()=>{visibleLimit+=25;render();};$('results').append(more);}
  renderDashboard(state);
}
function card(video,{includeId=true,scope=''}={}){
  const viewKey=scope?scope+':'+video.id:video.id;
  const box=el('article',undefined,'result'),top=el('div',undefined,'result-top'),heading=el('div');
  if(includeId)box.id='result-'+encodeURIComponent(video.id);
  const title=previewTitle(video)||'Saved post';
  heading.append(el('h3',title.length>180?title.slice(0,177)+'…':title),el('div',(video.collections.join(' · ')||'Unassigned')+` · ${video.attempts} attempt(s)`+(video.result?.provenance?.provider==='deepseek'?' · DeepSeek':''),'meta'));
  top.append(heading,el('span',videoStatus(video),'pill'));box.append(top);if(video.thumbnailUrl||video.result)box.append(thumbnailNode(document,video.thumbnailUrl));
  if(['pending','retry_wait'].includes(video.status)&&video.result?.provenance?.provider==='deepseek')box.append(el('p','Queued for another analysis. Start a batch to run it; the notes below are from the previous analysis.','small'));
  if(video.septemberOnly)box.append(el('p','September export only','pill'));
  // A post DeepSeek was unsure about: say why and let the owner choose the project.
  if(video.result?.needsReview&&!['pending','running','retry_wait'].includes(video.status)){
    const review=video.result.needsReview,row=el('div',undefined,'review'),select=el('select'),move=el('button','Move to project','secondary');
    box.append(el('p','Needs Review: '+review.reason+(review.suggested?.length?' Possible match: '+review.suggested.join(', ')+'.':'')));
    select.setAttribute('aria-label','Choose a project: '+(video.result.title||video.title));select.append(new Option('Choose a project',''));
    for(const project of state.projects||[])select.append(new Option(project.name,project.id));
    select.value=moveChoices.get(video.id)||'';select.onchange=()=>moveChoices.set(video.id,select.value);
    move.onclick=()=>action('/api/posts/move',{id:video.id,projectId:select.value}).then(()=>message('Project choice saved. No paid call.')).catch(()=>{});
    row.append(select,move);box.append(row);
  }
  const answers=answerSections(video);
  if(video.result?.recipe){const recipe=video.result.recipe;const recipeBox=el('div',undefined,'recipe-card');recipeBox.append(el('h4','Ingredients'));const ingredients=el('ul');recipe.ingredients.forEach(line=>ingredients.append(el('li',line)));recipeBox.append(ingredients);if(!recipe.ingredients.length)recipeBox.append(el('p','Ingredients not given.'));recipeBox.append(el('h4','Instructions'));const steps=el('ol');recipe.instructions.forEach(line=>steps.append(el('li',line)));recipeBox.append(steps);if(!recipe.instructions.length)recipeBox.append(el('p','Steps not shown.'));if(!recipe.fullRecipeShown)recipeBox.append(el('p','Full recipe not shown in the video','notice'));box.append(recipeBox);
  }else if(answers){
  const answerBox=el('div',undefined,'answer-grid'),expanded=openAnswers.has(viewKey),explanations=[];
  for(const [key,question] of [['what','What is this?'],['why','Why is it useful?'],['next','What can I do with it?']]){
    const item=el('div'),list=el('ul');for(const bullet of answers[key].bullets)list.append(el('li',bullet));
    const explanation=el('p',answers[key].explanation);explanation.id=`answer-${scope}-${video.id}-${key}`;explanation.dataset.answerDetails='true';explanation.dataset.videoId=viewKey;explanation.hidden=!expanded;
    item.append(el('h4',question),list,explanation);answerBox.append(item);explanations.push(explanation);
  }
  const more=el('button',expanded?'Give me less':'Give me more','secondary');more.setAttribute('aria-expanded',String(expanded));more.setAttribute('aria-controls',explanations.map(node=>node.id).join(' '));
  more.onclick=()=>{const show=more.getAttribute('aria-expanded')!=='true';more.setAttribute('aria-expanded',String(show));more.textContent=show?'Give me less':'Give me more';for(const explanation of explanations)explanation.hidden=!show;};
  box.append(answerBox,more);
  }else if(hasDeepSeekResult(video)){box.append(el('p',shortSummary(video),'result-summary'));}else{box.append(el('p',videoStatus(video)));if(video.status==='needs_analysis')box.append(el('p','Saved text is ready; a DeepSeek summary is still needed.','small'));}
  if(video.result?.validationWarnings?.length&&!answerSections(video))box.append(el('p','Summary saved. Some answers need formatting; open Show more for the original response.','small'));
  const link=el('a','Open original Instagram video');link.href=video.url;link.target='_blank';link.rel='noopener noreferrer';box.append(link);
  if(video.result?.skipReason==='insufficient_content')box.append(el('p',video.result.classificationReason||video.result.summary));
  if(video.status==='failed')box.append(el('p',failedReason(video),'failure-reason'));
  if(hasDeepSeekResult(video)&&video.result?.claims?.length){const check=el('button','Check claims','secondary claim-check');const feedback=el('p');feedback.setAttribute('role','status');check.onclick=async()=>{check.disabled=true;try{const preview=await action('/api/claims/preview',{id:video.id});const extra=preview.skipped?' '+preview.skipped+' more claim(s) will stay NOT VERIFIED.':'';if(!window.confirm(`Check ${preview.claims} claim(s)? Estimated cost: about $${preview.estimatedUSD.toFixed(4)} (${preview.claims} free Brave search(es) plus one DeepSeek call).${extra}`)){feedback.textContent='Cancelled. No paid call made.';return;}const result=await action('/api/claims/confirm',{token:preview.token,confirmed:true});message(result.message);feedback.textContent=result.message;}catch(error){feedback.textContent=error.message;}finally{check.disabled=false;}};box.append(check,feedback);}
  const result=video.result;
  if(result){
    const details=el('details',undefined,'result-details'),content=el('div');details.dataset.videoId=viewKey;details.open=openDetails.has(viewKey);details.append(el('summary','Show more — transcript, evidence and recommendations'),content);box.append(details);
    for(const [label,value] of evidenceLabels(result))content.append(el('p',`${label}: ${value}`,'small'));
    content.append(el('p',result.summary||(video.status==='skipped'?'This video was skipped.': 'Media extraction finished. Research is incomplete: a transcript, visual interpretation, and independent evidence still need to be produced.')));
    if(result.savedAnswerDetails){content.append(el('h4','Saved answers (original format)'));for(const [key,label] of [['what','What is this?'],['why','Why is it useful?'],['next','What can I do with it?']]){const answer=result.savedAnswerDetails[key];if(!answer)continue;content.append(el('h5',label));if(Array.isArray(answer.bullets)){const list=el('ul');for(const bullet of answer.bullets)if(typeof bullet==='string')list.append(el('li',bullet));content.append(list);}if(typeof answer.explanation==='string')content.append(el('p',answer.explanation));}}
    if(result.analysisFailure)content.append(el('p',result.analysisFailure));
    if(result.extraction?.reason)content.append(el('p',result.extraction.reason));
    for(const warning of [...(result.extraction?.warnings||[]),...(result.validationWarnings||[]),...(result.inputWarnings||[])])content.append(el('p',warning,'small'));
    const facts=el('div',undefined,'facts');
    for(const [label,value] of [['Evidence status',result.verification||'NOT VERIFIED'],['Extracted samples',`${result.extraction?.framesExtracted??0} frames · ${Math.round(result.extraction?.durationSeconds??0)} seconds`],['Transcript',result.transcript||'Not available'],['Media retention','Temporary videos, audio and analysis frames are removed. One small preview image may be kept.']]){const fact=el('div',undefined,'fact');fact.append(el('strong',label),el('span',value));facts.append(fact);}content.append(facts);
    if(result.videoNotes){const notes=result.videoNotes;content.append(el('h4',notes.backup?'What the backup video AI saw':'What Gemini saw'),el('p',notes.summary),el('p',(notes.model?'Model: '+notes.model+'. ':'')+'Confidence: '+notes.confidence+(notes.unclear?.length?'. Unclear: '+notes.unclear.join('; '):''),'small'));if(notes.onScreenText?.length)content.append(el('p','On-screen text: '+notes.onScreenText.join(' · '),'small'));if(notes.takeaways?.length)content.append(el('p','Takeaways: '+notes.takeaways.join(' · '),'small'));}
    if(result.ocr?.length){content.append(el('h4','On-screen text (Windows OCR)'));const lines=el('ul');for(const entry of result.ocr)lines.append(el('li',entry.text||''));content.append(lines);}
    if(result.visualFindings?.length){content.append(el('h4','Visual observations'));const list=el('ul');for(const finding of result.visualFindings)list.append(el('li',typeof finding==='string'?finding:JSON.stringify(finding)));content.append(list);}
    if(result.claims?.length){content.append(el('h4','Claims to verify'));const list=el('ul');for(const claim of result.claims){const text=typeof claim==='string'?claim:claim.claim;const row=el('li',`${text} — ${claim.status||'NOT VERIFIED'}`);if(claim.reason)row.append(el('span',' — '+claim.reason,'small'));for(const source of claim.sources||[]){try{const url=new URL(source.url);if(url.protocol!=='https:')continue;const link=el('a',` · ${source.title||url.hostname}`);link.href=url.href;link.target='_blank';link.rel='noopener noreferrer';row.append(link);}catch{}}list.append(row);}content.append(list);content.append(el('p','Checked claims cite the public pages that were found. The saved result stays NOT VERIFIED; unchecked claims keep NOT VERIFIED.','small'));}
    for(const recommendation of result.recommendations||[]){const block=el('div',undefined,'recommendation');block.append(el('strong',`${recommendation.project}: ${recommendation.application}`),el('p',`Difficulty: ${recommendation.difficulty||'Not estimated'} · Cost: ${recommendation.estimatedCost||'Not estimated'}`),el('p',`Risks: ${recommendation.risks||'Not assessed'}`),el('p',`Further investigation: ${recommendation.worthInvestigating||'Not assessed'} · Priority: ${recommendation.priority||'unranked'}`));if(recommendation.alreadyHave)block.append(el('p','Already have this.','notice'));content.append(block);}
    if(result.recommendations?.length){const row=el('div',undefined,'review'),label=el('label','Recommendation decision'),select=el('select');select.setAttribute('aria-label',`Review ${video.title}`);for(const name of ['New','Under Review','Approved','Rejected','Implemented']){const option=el('option',name);option.selected=name===video.review_status;select.append(option);}select.onchange=()=>action('/api/review',{id:video.id,status:select.value}).then(()=>message('Decision saved. No project changes were made.')).catch(()=>{});row.append(label,select);content.append(row,el('p','This decision applies to this video’s recommendation set. “Implemented” is an owner record, not an action.','small'));}
  }
  if(['failed','skipped','needs_analysis'].includes(video.status)){const retry=el('button',video.status==='failed'?'Try again':'Queue another analysis','secondary');retry.onclick=()=>action('/api/retry',{id:video.id}).then(()=>message('Added to the to-do list. Start a batch when ready.')).catch(()=>{});box.append(retry);}
  return box;
}
$('import').onclick=async()=>{try{const files=[...$('files').files];if(!files.length)return message('Choose saved-post or saved-collection HTML/JSON files first.');if(files.length>INPUT_LIMITS.importFilesPerRequest)return message('Choose at most 10 files.');for(const file of files)validateImportFile(file.name,file.size);const result=await action('/api/import',{files:await Promise.all(files.map(async file=>({name:file.name,content:await file.text()})))});if(result)message(result.results.map(x=>`${x.filename}: ${x.added} new, ${x.existing} existing. ${x.warnings.join(' ')}`).join('\n'));}catch(e){message(e.message);}};
$('add-links').onclick=async()=>{const button=$('add-links');if(button.disabled)return;button.disabled=true;highlightedLinks=new Set();try{await submitLinks({links:$('links').value,collection:$('manual-collection').value,request:body=>action('/api/links',body),show:text=>{$('links-feedback').textContent=text;},accepted:result=>{highlightedLinks=new Set(result.ids||[]);const picker=$('batch-collection');const ids=new Set(result.ids||[]),eligible=state.videos.filter(v=>ids.has(v.id)&&['pending','retry_wait'].includes(v.status));if(!eligible.length)return 'Open its saved result, or queue another analysis if needed.';if(eligible.every(v=>collectionExcluded(v,state.excludedCollections||[])))return 'Saved in an excluded collection; include it to see it in the preview.';const chosen=[...picker.selectedOptions].map(o=>o.value),inFilter=eligible.every(v=>chosen.includes('All')||chosen.some(name=>v.collections.includes(name)||name==='Unassigned'&&!v.collections.length));if(!inFilter)for(const option of picker.options)option.selected=option.value==='All';render();const item=[...$('batch-preview').children].find(row=>ids.has(row.dataset.videoId));if(!item)return 'It is waiting in My library; the preview shows the next selected posts.';return !inFilter?'Preview now shows all collections so this link is visible.':'Highlighted in Next batch preview.';}});}finally{button.disabled=false;}};
$('research-filter').onchange=()=>{resultFilter=$('research-filter').value;render();};
$('batch-size').onchange=()=>render();
for(const id of ['failed-only','force-analysis','resort-finished','analysis-engine'])$(id).onchange=()=>render();
$('batch-collection').onchange=()=>{const picker=$('batch-collection');const values=[...picker.selectedOptions].map(o=>o.value),previous=JSON.parse(picker.dataset.previous||'[]');if(values.includes('All')&&!previous.includes('All'))for(const option of picker.options)option.selected=option.value==='All';else if(values.length>1)for(const option of picker.options)if(option.value==='All')option.selected=false;render();};
// Keep progress, cancellation and errors beside Start, even on long library pages.
// This button can only fetch files. Start batch still shows the model cost for approval.
$('prepare-media').onclick=async()=>{
  if(batchPending||!state)return;
  const body={size:Number($('batch-size').value),collection:[...$('batch-collection').selectedOptions].map(o=>o.value)};
  if(!confirm('Download media for the next waiting posts and keep it locally until analysis? No AI calls. Use Start batch separately to approve analysis.'))return;
  batchPending=true;
  $('prepare-media').disabled=$('start').disabled=true;
  const feedback=$('batch-feedback');
  try{
    await action('/api/batch/prepare',body,false);
    feedback.textContent='Preparation leaves posts waiting for Start batch.';
  }catch(error){feedback.textContent=error.message;}
  finally{batchPending=false;await refresh();}
};
$('start').onclick=async()=>{
  if(batchPending||!state)return;
  const feedback=$('batch-feedback');
  const body={size:Number($('batch-size').value),collection:[...$('batch-collection').selectedOptions].map(o=>o.value)};
  if(state.researchProvider==='local'){
    body.failedOnly=$('failed-only').checked;
    body.force=$('force-analysis').checked;
    body.resort=$('resort-finished').checked;
    body.split={local:false,alternate:true,all:'all'}[$('analysis-engine').value];
  }
  batchPending=true;
  $('analysis-options').disabled=true;
  for(const id of ['start','batch-size','batch-collection'])$(id).disabled=true;
  feedback.textContent=body.failedOnly?'Checking failed posts…':'Checking waiting posts…';
  try{
    const preview=await action('/api/batch/preview',body,false);
    const cost=state.researchProvider==='local'&&!body.split?'Local analysis.':'Estimated cost up to $'+preview.estimatedUSD.toFixed(4)+'.';
    const titles=preview.paidTitles?.length?'\nPaid posts:\n'+preview.paidTitles.join('\n'):'';
    if(!window.confirm('Start '+preview.count+' posts? '+cost+' '+preview.note+titles)){
      feedback.textContent='Batch cancelled. No posts started.';
      return;
    }
    feedback.textContent='Starting batch…';
    if(preview.token)Object.assign(body,{token:preview.token,confirmed:true});
    await action('/api/start',body,false);
    $('analysis-engine').value='local';
    $('force-analysis').checked=false;
    $('resort-finished').checked=false;
    feedback.textContent='Batch started. See progress below.';
    try{await refresh();}catch{feedback.textContent='Batch started. Reload to check progress.';}
  }catch(error){feedback.textContent=error.message;}
  finally{
    batchPending=false;
    const blocked=state.queue.running||state.queue.active>0;
    $('analysis-options').disabled=blocked;
    $('start').disabled=blocked||state.rechecks?.running||state.combining?.running||state.applying?.running;
    for(const id of ['batch-size','batch-collection'])$(id).disabled=blocked;
  }
};
$('pause').onclick=async()=>{
  const feedback=$('batch-feedback');
  feedback.textContent='Stopping…';
  try{
    await action('/api/stop');
    feedback.textContent='Stopped new work. Active posts will finish.';
  }catch(error){feedback.textContent=error.message;}
};
$('refresh-balance').onclick=()=>action('/api/balance').then(()=>message('DeepSeek balance refreshed. No research request was made.')).catch(()=>{});
$('instagram-connect').onclick=()=>action('/api/instagram/connect').then(r=>{if(r)message(r.message);}).catch(()=>{});
$('instagram-confirm').onclick=()=>action('/api/instagram/confirm').then(r=>{if(r)message(r.message);}).catch(()=>{});


let combinePreview;
async function previewCombination(project,videoIds){try{const preview=await action('/api/projects/combine/preview',{id:project.id,...(videoIds?{videoIds}:{})});if(!preview)return;combinePreview=preview;$('combine-summary').textContent=`Combine ${preview.count} analyzed results for ${preview.project}. Estimated cost: up to about $${preview.estimatedUSD.toFixed(4)}. ${preview.note}`;$('combine-review').hidden=false;location.hash='project-ideas';showView();$('combine-review').scrollIntoView({behavior:'smooth',block:'center'});}catch{}}
function appendCombinations(group,project,videos){
 const sources=combinationSources(videos,project,state.excludedCollections||[]),allowed=new Set(sources.map(v=>v.videoId));
 const disabled=sources.length<2||state.queue.running||state.queue.active>0||state.rechecks?.running||state.combining?.running;
 const combine=el('button','Combine ideas','secondary');combine.disabled=disabled;combine.onclick=()=>previewCombination(project);group.append(combine,el('p',sources.length+(sources.length===1?' analyzed result available':' analyzed results available'),'small'));
 const sets=(state.combinedPlans||[]).filter(set=>set.projectId===project.id),current=sets.find(set=>set.plans.length===1&&set.plans[0].kind==='merged');
 if(!sets.length){group.append(el('p','No merged plan yet.','small'));return;}
 const refresh=el('button','Refresh','secondary');refresh.setAttribute('aria-label','Refresh combined plans for '+project.name);refresh.disabled=disabled;refresh.onclick=()=>previewCombination(project);group.append(refresh);
 if(!current?.sources?.some(source=>source.selected)&&!sameCombinationSources(current?.sources||[],sources))group.append(el('p','Saved results have changed. Refresh to combine the latest ideas.','small'));
 function renderSet(set){const section=el('section',undefined,'combined-set');const date=new Intl.DateTimeFormat('en-US',{timeZone:'America/New_York',year:'numeric',month:'short',day:'numeric',hour:'numeric',minute:'2-digit'}).format(new Date(set.createdAt));section.append(el('h4',set.plans[0]?.kind==='merged'?'Merged plan':'Earlier combined plans'),el('p',date+' · NOT VERIFIED','small'));
  const selectedAllowed=new Set(set.sources.filter(source=>source.selected&&dashboardVideos(state.videos).some(v=>v.id===source.videoId&&!collectionExcluded(v,state.excludedCollections||[])&&!['failed','skipped'].includes(v.status))).map(source=>source.videoId));const plans=set.plans.filter(plan=>plan.videoIds.every(id=>allowed.has(id)||selectedAllowed.has(id)));if(!plans.length)section.append(el('p','Plans using excluded or no-longer-matched results are hidden.','small'));
  plans.forEach((plan,index)=>{const article=el('article',undefined,'combined-plan');if(plan.kind==='merged'){article.append(el('h4',plan.title),el('p',plan.goal));const steps=el('ol');for(const step of plan.steps){const row=el('li');row.append(el('p',step.instruction));const sources=el('p',undefined,'small');sources.append(document.createTextNode('From: '));step.videoIds.forEach((id,i)=>{const video=state.videos.find(v=>v.id===id),link=el('a',video?.result?.title||video?.title||id);if(i)sources.append(document.createTextNode(' · '));if(video){link.href=video.url;link.target='_blank';link.rel='noopener noreferrer';}sources.append(link);});row.append(sources);steps.append(row);}article.append(steps);section.append(article);return;}article.append(el('h4',plan.name));const list=el('ul');plan.bullets.forEach(b=>list.append(el('li',b)));article.append(list);const links=el('p',undefined,'small');links.append(document.createTextNode('Uses: '));plan.videoIds.forEach((id,i)=>{const video=state.videos.find(v=>v.id===id);if(i)links.append(document.createTextNode(' · '));const link=el('a',video?.result?.title||id);if(video){link.href=video.url;link.target='_blank';link.rel='noopener noreferrer';}links.append(link);});article.append(links);
   if(plan.formatWarning)article.append(el('p',plan.formatWarning,'small'));
   const details=el('details');details.dataset.combinedDetail=set.id+':'+index;details.open=openCombined.has(details.dataset.combinedDetail);details.append(el('summary','Give me more'),el('h5','What they do together'),el('p',plan.together),el('h5','First step to try'),el('p',plan.firstStep));article.append(details);section.append(article);});return section;}
 if(current)group.append(renderSet(current));else group.append(el('p','No merged plan yet. Earlier plans are kept below.','small'));const history=sets.filter(set=>set!==current);if(history.length){const earlier=el('details');earlier.dataset.combinedDetail='history:'+project.id;earlier.open=openCombined.has(earlier.dataset.combinedDetail);earlier.append(el('summary','Earlier plans'));history.forEach(set=>earlier.append(renderSet(set)));group.append(earlier);}
}
$('combine-confirm').onclick=()=>{if(!combinePreview)return;action('/api/projects/combine/confirm',{token:combinePreview.token,confirmed:true}).then(()=>{combinePreview=null;$('combine-review').hidden=true;message('Combining saved ideas. No videos will be downloaded.');}).catch(()=>{});};
$('combine-cancel').onclick=()=>{combinePreview=null;$('combine-review').hidden=true;};
let exclusionsFingerprint='';
function renderExclusions(videos,excluded){
 const names=[...new Map([...videos.flatMap(v=>v.collections),...excluded].map(name=>[collectionKey(name),name])).values()].sort((a,b)=>Number(excluded.some(n=>collectionKey(n)===collectionKey(b)))-Number(excluded.some(n=>collectionKey(n)===collectionKey(a)))||a.localeCompare(b));const fingerprint=JSON.stringify([names,excluded]);if(fingerprint===exclusionsFingerprint)return;exclusionsFingerprint=fingerprint;
 $('excluded-options').replaceChildren(...names.map(name=>{const label=el('label'),input=el('input');input.type='checkbox';input.checked=excluded.some(item=>collectionKey(item)===collectionKey(name));input.onchange=()=>action('/api/collections/exclusion',{name,excluded:input.checked}).catch(()=>{input.checked=!input.checked;});label.append(input,document.createTextNode(' '+name));return label;}));
}
function renderSkipped(videos,excluded){
 const skipped=videos.filter(v=>!v.sentTo&&(collectionExcluded(v,excluded)||visualReference(v)||v.status==='skipped')).sort((a,b)=>Number(visualReference(b))-Number(visualReference(a)));$('skipped-summary').textContent='Give me more — '+skipped.length+' excluded posts';
 $('skipped-items').replaceChildren(...skipped.slice(0,skippedLimit).map(video=>{const row=el('div',undefined,'skipped-row');const open=el('a','Open on Instagram','personafy-open');open.href=video.url;open.target='_blank';open.rel='noopener noreferrer';row.append(thumbnailNode(document,video.thumbnailUrl),postTitleLink(video),open,el('p',visualReference(video)?'Excluded: visual reference':collectionExcluded(video,excluded)?'Excluded collection':video.result?.classificationReason||video.result?.extraction?.reason||'Excluded: this post has no supported video.','small'));const retry=el('button','Not reference — analyze it','secondary');retry.onclick=()=>action('/api/reference/override',{id:video.id}).then(result=>{if(result)message(result.message);}).catch(()=>{});if(collectionExcluded(video,excluded)||visualReference(video))row.append(retry);const organize=el('button','Organize','secondary');organize.onclick=()=>board.choose([video.id]);row.append(organize);return row;}));
 if(!skipped.length)$('skipped-items').append(el('p','No skipped posts.','small'));if(skipped.length>skippedLimit){const more=el('button','Show 10 more skipped posts','secondary');more.onclick=()=>{skippedLimit+=10;render();};$('skipped-items').append(more);}
}
let renderedProjects='';
const applyMessages=new Map();
function savedApplyPlan(projectId,videoId){return (state.applyPlans||[]).find(item=>item.projectId===projectId&&item.videoId===videoId)?.plan||null;}
function applyPlanCard(plan){
  const box=el('div',undefined,'apply-plan');
  box.append(el('h4','Apply plan'),el('p',plan.changes),el('p',plan.touches,'small'),el('p','Effort: '+plan.effort,'small'));
  if(plan.alreadyHave)box.append(el('p','Already have this.'+(plan.alreadyHaveReason?' '+plan.alreadyHaveReason:''),'notice'));
  const prompt=el('pre',plan.buildPrompt,'apply-prompt');
  const copy=el('button','Copy build prompt','secondary');
  copy.onclick=()=>{navigator.clipboard?.writeText(plan.buildPrompt).then(()=>copy.textContent='Copied').catch(()=>copy.textContent='Select the prompt and copy it');};
  box.append(el('p','Build prompt', 'small'),prompt,copy,el('p','Saved with this idea. No new DeepSeek call was made.','small'));
  return box;
}
function renderApply(project,video){
  const wrap=el('div',undefined,'apply-box');
  const key=project.id+':'+video.id;
  const saved=savedApplyPlan(project.id,video.id);
  if(saved){wrap.append(applyPlanCard(saved));return wrap;}
  const button=el('button','Apply this','secondary apply-button');
  const feedback=el('p',applyMessages.get(key)||'', 'small apply-feedback');feedback.setAttribute('role','status');
  const applying=state.applying&&state.applying.videoId===video.id?state.applying:null;
  if(applying?.running){button.disabled=true;feedback.textContent='Building one apply plan…';}
  if(applying?.error)feedback.textContent=applying.error;
  button.onclick=async()=>{
    button.disabled=true;applyMessages.set(key,'Checking the idea and preparing a cost estimate…');feedback.textContent='Checking the idea and preparing a cost estimate…';
    try{
      const preview=await action('/api/projects/apply/preview',{projectId:project.id,videoId:video.id});
      if(!preview){button.disabled=false;return;}
      if(preview.saved){feedback.textContent='Saved plan loaded. No paid call.';render();return;}
      const ok=window.confirm('Get a short apply plan for this idea? Estimated cost: up to $'+preview.estimatedUSD.toFixed(4)+'. Maximum $0.01. One DeepSeek call; no project files will be changed.');
      if(!ok){applyMessages.set(key,'Cancelled. No paid call made.');feedback.textContent='Cancelled. No paid call made.';button.disabled=false;return;}
      await action('/api/projects/apply/confirm',{token:preview.token,confirmed:true});
      applyMessages.set(key,'Sending one request to DeepSeek. The plan will appear here.');feedback.textContent='Sending one request to DeepSeek. The plan will appear here.';
      message('Apply plan requested. Estimated cost up to $'+preview.estimatedUSD.toFixed(4)+'.');
    }catch(error){applyMessages.set(key,error.message);feedback.textContent=error.message;button.disabled=false;}
  };
  wrap.append(button,feedback);return wrap;
}
function renderProjects(projects,videos,coachlab){
 const fingerprint=JSON.stringify(projects),host=$('my-project-list');
 if(fingerprint!==renderedProjects){renderedProjects=fingerprint;host.replaceChildren(...projects.map(project=>{
  const row=el('article',undefined,'panel project-group project-card');row.dataset.projectCard=project.id;row.id='project-'+project.id;row.append(el('h3',project.name+(project.enabled?'':' (off)')),el('p',project.description,'project-description'));
  if(project.technicalDescription){const technical=el('details');technical.append(el('summary','Give me more'),el('p',project.technicalDescription,'small'));row.append(technical);}
  row.append(el('div',undefined,'matched-ideas'),el('div',undefined,'combined-ideas'));
  const controls=el('div',undefined,'project-controls'),details=el('details'),form=el('form');details.append(el('summary','Edit'));
  const name=el('input');name.value=project.name;name.required=true;name.maxLength=80;name.setAttribute('aria-label','Project name for '+project.name);
  const description=el('textarea');description.value=project.description;description.required=true;description.maxLength=3000;description.rows=3;description.setAttribute('aria-label','Project description for '+project.name);
  // The two editable boxes DeepSeek reads for this project. Drafts pre-fill until the owner saves.
  const what=el('textarea');what.value=project.profile?.what??project.draft?.what??'';what.maxLength=3000;what.rows=4;what.setAttribute('aria-label','What this project is for '+project.name);
  const uses=el('textarea');uses.value=project.profile?.uses??project.draft?.uses??'';uses.maxLength=3000;uses.rows=4;uses.setAttribute('aria-label','What this project already uses for '+project.name);
  const save=el('button','Save changes');save.type='submit';form.append(name,description,el('label','What this project is'),what,el('label','What it already uses (tools, features, tech)'),uses,save);form.onsubmit=event=>{event.preventDefault();Promise.all([action('/api/projects/save',{id:project.id,name:name.value,description:description.value,enabled:project.enabled}),action('/api/projects/profile',{id:project.id,what:what.value,uses:uses.value})]).then(()=>message('Project saved.')).catch(()=>{});};details.append(form);
  const remove=el('button','Delete project','secondary'),confirmation=el('div');confirmation.hidden=true;confirmation.append(el('p','Delete '+project.name+'? Saved findings will be kept.'));const yes=el('button','Confirm delete'),no=el('button','Cancel','secondary');yes.onclick=()=>action('/api/projects/delete',{id:project.id,confirmed:true}).catch(()=>{});no.onclick=()=>confirmation.hidden=true;confirmation.append(yes,no);remove.onclick=()=>confirmation.hidden=false;
  const recheck=el('button','Re-check older results','secondary');recheck.disabled=!project.enabled;recheck.onclick=async()=>{try{const preview=await action('/api/projects/recheck/preview',{id:project.id});if(!preview)return;recheckPreview=preview;$('recheck-summary').textContent=`Re-check ${preview.count} videos for ${preview.project}. Estimated cost: up to about $${preview.estimatedUSD.toFixed(4)}. ${preview.note}`;$('recheck-confirm').disabled=preview.count===0;$('recheck-review').hidden=false;$('recheck-review').scrollIntoView({behavior:'smooth',block:'center'});}catch{}};details.append(remove,recheck,confirmation);
  const toggle=el('button',project.enabled?'Turn off':'Turn on','secondary');toggle.onclick=()=>action('/api/projects/save',{id:project.id,name:project.name,description:project.description,enabled:!project.enabled}).catch(()=>{});controls.append(details,toggle);row.append(controls);return row;
 }));}
 const cards=new Map([...host.children].map(row=>[row.dataset.projectCard,row]));
 for(const project of projects){const row=cards.get(project.id);if(!row)continue;const matches=projectVideoIdeas(videos,project,projects);
  const slot=row.querySelector('.matched-ideas');slot.replaceChildren(...matches.map(({video,recommendations})=>{const idea=el('article',undefined,'idea project-video');idea.id=projectResultAnchor(project.id,video.id);const titleButton=el('button',video.result?.title||video.title,'card-title');titleButton.onclick=()=>openFullResult(video);idea.append(titleButton,el('span',project.name,'project-tag'),el('span',videoStatus(video),'pill'),el('span',hasDeepSeekResult(video)?'DeepSeek':'Older keyword match','pill'),thumbnailNode(document,video.thumbnailUrl),el('p',shortSummary(video),'result-summary'));const list=el('ul');for(const recommendation of recommendations)for(const line of projectIdeaBullets(recommendation.application))list.append(el('li',line));idea.append(list);if(recommendations[0]&&!recommendations[0].alreadyHave)idea.append(renderApply(project,video));const pick=el('label',undefined,'send-row'),box=document.createElement('input');box.type='checkbox';box.checked=projectSelected.has(video.id);box.onchange=()=>{box.checked?projectSelected.add(video.id):projectSelected.delete(video.id);render();};pick.append(box,document.createTextNode(' Select to send'));idea.append(pick);const problem=sendProblem(video);if(problem)idea.append(el('p',problem,'small send-problem'),hideButton(video));
   const more=el('details');more.dataset.combinedDetail='idea:'+project.id+':'+video.id;more.open=openCombined.has(more.dataset.combinedDetail);more.append(el('summary','Give me more'),card(video,{includeId:false,scope:project.id}));idea.append(more);idea.onclick=event=>{if(!event.target.closest('button,a,summary,input,select,details'))openFullResult(video);};return idea;}));
  // The same send bar in every project: tick posts, then choose where they belong.
  if(matches.length){
   const ids=matches.map(({video})=>video.id),chosen=ids.filter(id=>projectSelected.has(id)),bar=el('div',undefined,'coachlab-send-bar');
   const label=el('label',undefined,'coachlab-selectall'),all=document.createElement('input');all.type='checkbox';all.checked=chosen.length===ids.length;all.onchange=()=>{for(const id of ids)all.checked?projectSelected.add(id):projectSelected.delete(id);render();};label.append(all,document.createTextNode(' Select all'));
   const count=chosen.length?' ('+chosen.length+')':'',toPersonafy=el('button','Send selected to Personafy'+count),toLab=el('button','Send selected to CoachLab'+count,'secondary');
   toPersonafy.disabled=!chosen.length;toLab.disabled=!chosen.length||!coachlab?.configured;
   toPersonafy.onclick=()=>sendProjectPosts(project.id,'personafy',chosen);toLab.onclick=()=>sendProjectPosts(project.id,'coachlab',chosen);
   const feedback=el('p',projectMessages.get(project.id)||'Sent posts leave this list. They stay under Sent posts in Research Results.','coachlab-feedback');feedback.setAttribute('role','status');
   bar.append(label,toPersonafy,toLab,feedback);if(!coachlab?.configured)bar.append(el('span','CoachLab is not connected.','small'));slot.prepend(bar);
  }
  if(!matches.length)slot.append(el('p','No matches yet','small'));
  const combined=row.querySelector('.combined-ideas');combined.replaceChildren();appendCombinations(combined,project,videos);
 }
}
let recheckPreview;
$('project-add').onsubmit=event=>{event.preventDefault();action('/api/projects/save',{name:$('project-name').value,description:$('project-description').value,enabled:true}).then(()=>{$('project-add').reset();message('Project added.');}).catch(()=>{});};
$('recheck-confirm').onclick=()=>{if(!recheckPreview)return;action('/api/projects/recheck/confirm',{token:recheckPreview.token,confirmed:true}).then(()=>{$('recheck-review').hidden=true;recheckPreview=null;message('Confirmed re-check started.');}).catch(()=>{});};
$('recheck-cancel').onclick=()=>{$('recheck-review').hidden=true;recheckPreview=null;};

showView();refresh().then(showView).catch(e=>message(e.message));setInterval(()=>{if(!busy&&!batchPending&&!document.hidden&&!polling){polling=true;refresh(false).then(()=>{missedPolls=0;}).catch(error=>{
    if(error instanceof TypeError&&/fetch|network/i.test(error.message)){if(++missedPolls>=2)message(unavailableMessage);}
    else message('Dashboard update failed. Reload this page to reconnect.');
  }).finally(()=>{polling=false;});}},3000);
