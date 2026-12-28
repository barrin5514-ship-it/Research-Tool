// Turns "which step is running, and since when" into progress bars. No page code here, so it can be tested.
// Each step fills its own part of the bar. The seconds are what the step usually takes on this computer (measured 26 Dec 2026).
// Within a step the bar is an estimate, so it slows down near the end of the step and never claims more than has happened.
const STEPS={
  download:{from:0,to:14,seconds:15,text:'Downloading'},
  pageRead:{from:14,to:22,seconds:17,text:'Reading the post page'},
  prepare:{from:22,to:26,seconds:3,text:'Getting the video ready'},
  gemini:{from:26,to:88,seconds:60,text:'Gemini is watching'},
  backup:{from:26,to:88,seconds:90,text:'The backup is watching'},
  summary:{from:88,to:99,seconds:8,text:'The AI is sorting it'}
};
export const SEND_SECONDS=15;
const within=(elapsedMs,seconds)=>1-Math.exp(-1.6*Math.max(0,elapsedMs)/1000/seconds);
/** 0 to 99 for one post. "reached" is the highest point of the steps already finished, so the bar never goes back. */
export function stepProgress(step,now=Date.now()){
  const known=STEPS[step?.name],reached=step?.reached||0;
  if(!known)return {percent:reached,text:step?'Waiting for its turn':'Starting'};
  return {percent:Math.floor(Math.max(reached,known.from+(known.to-known.from)*within(now-step.since,known.seconds))),text:known.text};
}
/** Records a new step. The finished one counts in full. */
export function nextStep(previous,name,now=Date.now()){return {name,since:now,reached:Math.max(previous?.reached||0,STEPS[previous?.name]?.to||0,STEPS[name]?.from||0)};}
const whole=(done,parts,total)=>total?Math.min(100,Math.floor((done+parts/100)/total*100)):0;
/** The whole batch, counting posts that are partly done. */
export function batchPercent(queue={},now=Date.now()){return whole(queue.done||0,Object.values(queue.steps||{}).reduce((sum,step)=>sum+stepProgress(step,now).percent,0),queue.batchSize||0);}
/** Every bar to show now: the batch, each post being worked on, and each send. */
export function progressRows(state,now=Date.now(),labSend=null){
  const rows=[],q=state?.queue||{},title=id=>{const v=(state.videos||[]).find(x=>x.id===id);return v?.result?.title||v?.title||id;};
  if(q.running||q.active){
    if(q.batchSize>1)rows.push({id:'batch',title:(q.prepareOnly?'Preparing ':'Analyzing ')+q.batchSize+' posts',text:(q.done||0)+' of '+q.batchSize+' done'+(q.running&&q.done&&q.estimatedSecondsLeft?' · about '+Math.max(1,Math.ceil(q.estimatedSecondsLeft/60))+' min left':''),percent:batchPercent(q,now)});
    for(const [id,step] of Object.entries(q.steps||{}))rows.push({id:'post-'+id,title:title(id),...stepProgress(step,now)});
  }
  const hand=state?.referenceHandoff;
  if(hand?.running){
    const p=hand.progress;
    rows.push(p?.total?{id:'personafy',title:'Sending to Personafy',text:p.code?'Post '+(p.tried+1)+' of '+p.total+' · '+title(p.code):p.tried+' of '+p.total+' done · short pause before the next',percent:whole(p.tried,p.code?95*within(now-p.since,SEND_SECONDS):0,p.total)}:{id:'personafy',title:'Personafy references',text:'Checking what is new',percent:null});
  }else if(hand?.queued?.length)rows.push({id:'personafy-line',title:'Waiting to go to Personafy',text:hand.queued.length+(hand.queued.length===1?' post starts':' posts start')+' when the current work ends',percent:0});
  if(labSend)rows.push({id:'coachlab',title:'Sending to CoachLab',text:labSend.done+' of '+labSend.total+' done',percent:whole(labSend.done,0,labSend.total)});
  // Use completed items wherever a total is known. A moving bar means no total yet.
  for(const [key,text] of [['savedSync','Syncing Instagram'],['rechecks','Rechecking posts'],['combining','Combining ideas'],['applying','Building a plan'],['enrichment','Checking Instagram links and covers'],['wishlist','Checking prices'],['cleanup','Verifying Personafy copies']]){
    const work=state?.[key];
    if(!work?.running)continue;
    const count=Number.isFinite(work.done)&&work.total>0;
    rows.push({id:key,title:text,text:count?work.done+' of '+work.total+' checked':'Working…',percent:count?whole(work.done,0,work.total):null});
  }
  return rows;
}
/** Posts that were sent since the last look, for a short "Sent" line. */
export function justSent(before,after){
  if(!before)return [];
  const gone=v=>Boolean(v.sentTo&&!v.sentTo.pending&&v.sentTo.to!=='hidden'),old=new Map(before.map(v=>[v.id,gone(v)]));
  return after.filter(v=>gone(v)&&old.get(v.id)===false);
}
