import {subject} from '../public/library-routing.mjs';
// Sends fighting and workout posts to CoachLab by itself (owner, 26 Dec 2026), and does every other CoachLab send too.
import {sendToCoachLab} from './coachlab.mjs';
import {isFightPost,analyzed} from '../public/destinations.mjs';
const RETRY_MS=3600000,PER_RUN=10;
export class CoachlabSender{
  constructor({store,url='',token='',ownerEmail='',fetcher=fetch,now=Date.now,remember=()=>{}}){Object.assign(this,{store,url,token,ownerEmail,fetcher,now,remember});this.running=false;}
  get configured(){return Boolean(this.url&&this.token);}
  get auto(){return this.store.setting('coachlab-auto',true)!==false;}
  setAuto(value){if(typeof value!=='boolean')throw Error('Choose on or off.');this.store.setSetting('coachlab-auto',value);}
  async sendOne(id,sourceOnly=false){
    const video=this.store.get(id);
    if(!video)return {id,status:'skipped',reason:'Post not found.'};
    // An explicit link send can use the original caption without paying for research.
    // The automatic sender still requires a real analysis.
    const ready=analyzed(video);
    if(video.status==='running'||(!ready&&!sourceOnly))return {id,status:'skipped',reason:'Analyze this post first.'};
    if(sourceOnly&&this.store.coachlabSends().some(row=>row.video_id===id&&row.status==='sent'))return {id,status:'duplicate'};
    const title=video.result?.title||video.title;
    const post={title,url:video.url,summary:ready?video.result.summary:'Saved Instagram link. No analysis yet. '+(video.result?.caption||title),transcript:video.result?.transcript||'',collections:video.collections};
    try{const outcome=await sendToCoachLab({post,baseUrl:this.url,token:this.token,ownerEmail:this.ownerEmail,fetcher:this.fetcher});this.store.recordCoachlabSend(id,post.url,'sent','',this.now());this.store.setSentChoice(id,null);this.remember(id);return {id,status:outcome.duplicate?'duplicate':'sent'};}
    catch(error){this.store.recordCoachlabSend(id,post.url,'failed',error.message,this.now());return {id,status:'failed',reason:error.message};}
  }
  async send(ids,sourceOnly=false){
    if(!this.configured)throw Error('CoachLab is not connected. Add COACHLAB_URL and COACHLAB_IMPORT_TOKEN to the .env file, then restart.');
    if(!Array.isArray(ids)||!ids.length||ids.length>50)throw Error('Choose between 1 and 50 posts to send.');
    const results=[];for(const id of [...new Set(ids)])results.push(await this.sendOne(id,sourceOnly));
    const sent=results.filter(r=>['sent','duplicate'].includes(r.status)).length,left=results.filter(r=>r.reason);
    return {sent,results,message:`Sent ${sent} post${sent===1?'':'s'} to CoachLab.`+(left.length?` ${left.length} not sent: ${[...new Set(left.map(r=>r.reason))].join(' ')}`:'')};
  }
  /** The posts that still have to go. A failed one is tried again after an hour. */
  waiting(){
    const failed=new Map(this.store.coachlabSends().filter(s=>s.status==='failed').map(s=>[s.video_id,s.at])),refused=new Set(this.store.destinationFeedback().filter(d=>d.action==='not_coachlab').map(d=>d.videoId)),projects=this.store.projects();
    // Manual filing wins over automated routing.
    const filed=this.store.setting('library-files',{});
    return this.store.list().filter(v=>!Object.hasOwn(filed,v.id)&&subject(v)!=='food'&&!v.sentTo&&!refused.has(v.id)&&!(this.now()-failed.get(v.id)<RETRY_MS)&&isFightPost(v,projects)).map(v=>v.id);
  }
  async tick(){
    if(this.running||!this.configured||!this.auto)return 0;
    this.running=true;
    try{let sent=0;for(const id of this.waiting().slice(0,PER_RUN)){const result=await this.sendOne(id);if(result.status==='failed')break;/* The server is not answering; the rest wait. */if(result.status!=='skipped')sent++;}return sent;}
    finally{this.running=false;}
  }
}
