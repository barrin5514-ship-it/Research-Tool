import {nextStep} from '../public/progress.mjs';
export class ResearchQueue {
  constructor(store, processor, { concurrency = 1, readyInput = null, overlapSummary = false, minIntervalMs = 1500, now = Date.now } = {}) {
    if (!Number.isInteger(concurrency) || concurrency < 1 || concurrency > 2) throw new Error('Concurrency must be 1 or 2: one download and one analysis');
    this.readyInput=readyInput;
    // Vision may work ahead by one post. Only one writer can use the paid ledger.
    this.overlapSummary=overlapSummary;
    this.summaryDone=Promise.resolve();
    this.acquiring=false;
    // One vision pass at a time. DeepSeek can finish the previous summary separately.
    this.analysing=false;this.turns=[];
    this.store = store; this.processor = processor; this.concurrency = concurrency;
    this.minIntervalMs = minIntervalMs; this.now = now; this.active = new Map(); this.steps = new Map(); this.ids = new Set();
    this.running = false; this.lastStarted = -Infinity; this.pausedUntil = 0;
  }
  start(limit = 10, allowedIds, {prepareOnly=false}={}) {
    if (this.running) return this.status();
    if (this.active.size) return { ...this.status(), message: 'The current videos are finishing. Start another batch after they finish.' };
    if (!Number.isInteger(limit) || limit < 1 || limit > 25) throw new Error('Batch size must be between 1 and 25');
    // Freeze membership of each batch; imports during a batch cannot expand it.
    this.ids = new Set(this.store.list().filter(x => ['pending','retry_wait'].includes(x.status)&&(!allowedIds||allowedIds.has(x.id))).slice(0, limit).map(x => x.id));
    // Inspect only this batch. Retained files can start while a download is cooling down.
    this.readyIds=new Set();
    for(const id of this.ids){
      try{if(this.readyInput?.(id))this.readyIds.add(id);}
      catch{ /* If the folder cannot be inspected, keep ordinary pacing. */ }
    }
    // A preparation pass leaves the original pending rows and attempt counts alone.
    this.prepareOnly=prepareOnly;
    this.preparedIds=new Set();
    this.unpreparedIds=new Set();
    this.elapsedMs=0;
    this.finished=new Set();this.startedAt=this.now();this.durations=[];this.reason=null;
    this.running = this.ids.size > 0;
    this.tick();
    if (this.running) this.timer = setInterval(() => this.tick(), 250);
    return this.status();
  }
  // Gives the single analysis place to one video. The answer is a function that hands the place to the next one.
  // Release after vision succeeds or the queue handles a stop or failure.
  analysisTurn() {
    // After Stop nothing new is analyzed: the video goes back in the queue, and its file is kept, so it is not downloaded again.
    const back=()=>Object.assign(Error('The run was stopped before this video was analyzed.'),{requeue:true});
    if(!this.running)return Promise.reject(back());
    return new Promise((resolve,reject)=>{
      const grant=()=>{this.analysing=true;let used=false;resolve(()=>{if(used)return;used=true;this.analysing=false;this.turns.shift()?.grant();});};
      if(this.analysing)this.turns.push({grant,refuse:()=>reject(back())});else grant();
    });
  }
  tick() {
    if (!this.running) return;
    const now = this.now();
    while (this.active.size < this.concurrency) {
      const canAcquire=!this.acquiring&&now>=this.pausedUntil&&now-this.lastStarted>=this.minIntervalMs;
      const eligible=new Set([...this.ids].filter(id=>
        !this.finished.has(id)&&!this.active.has(id)&&(canAcquire||this.readyIds.has(id))
      ));
      if(!eligible.size)break;
      // Preparation never claims a row for analysis or triggers a destination handoff.
      const job=this.prepareOnly
        ? eligible.values().map(id=>this.store.get(id)).find(v=>v&&['pending','retry_wait'].includes(v.status)&&v.available_at<=now)
        : this.store.claim(now,eligible);
      if(!job)break;
      const ready=this.readyIds.has(job.id);
      const began=now;
      // How long this download had to wait for the 20-second pause, for the step times in the last-run view.
      const waitedMs=ready||!Number.isFinite(this.lastStarted)?0:Math.max(0,Math.min(now,this.lastStarted+this.minIntervalMs)-Math.max(this.lastStarted,this.startedAt));
      let acquiring=!ready;
      if(acquiring)this.acquiring=true;
      // Release the single download slot only after all external post reads finish.
      const acquired=()=>{
        if(!acquiring)return;
        acquiring=false;
        this.acquiring=false;
        this.lastStarted=this.now();
      };
      let endTurn=()=>{},endSummary=()=>{};
      const summaryTurn=async()=>{
        // Keep the vision slot while waiting so a third post cannot pass this one.
        await this.summaryDone;
        if(!this.running)throw Object.assign(Error('Stopped before summary.'),{requeue:true});
        this.summaryDone=new Promise(resolve=>{endSummary=resolve;});
        endTurn();
      };
      const controller = new AbortController();
      this.active.set(job.id, controller);
      this.steps.set(job.id,nextStep(null,'waiting',now));
      Promise.resolve().then(() => this.processor(job,controller.signal,{ready,acquired,waitedMs,prepareOnly:this.prepareOnly,summaryTurn:this.overlapSummary?summaryTurn:undefined,onStep:name=>{if(this.active.get(job.id)===controller)this.steps.set(job.id,nextStep(this.steps.get(job.id),name,this.now()));},analysisTurn:async()=>{endTurn=await this.analysisTurn();}}))
        .then(result => {
          if(this.prepareOnly){
            if(result.prepared)this.preparedIds.add(job.id);
            else this.unpreparedIds.add(job.id);
            this.finished.add(job.id);
            return;
          }
          if(controller.signal.aborted){this.store.interrupt(job.id,this.now());return;}
          const latest=this.store.get(job.id);
          if(latest?.status!=='running')return;
          if(latest.url!==job.url||latest.updated_at!==job.updated_at||
              JSON.stringify(latest.collections)!==JSON.stringify(job.collections)||
              (this.readyInput&&this.store.isExcluded?.(latest))){
            this.store.interrupt(job.id,this.now());
            this.ids.delete(job.id);
            return;
          }
          this.store.finish(job.id,result,this.now());
          this.finished.add(job.id);
        })
        .catch(error => {
          if(this.prepareOnly){
            // A failed download stays pending. Access warnings halt the entire pass.
            this.unpreparedIds.add(job.id);
            this.finished.add(job.id);
            if(error.stopBatch||error.setAside||error.safetyStop||error.retryAfterMs||error.code==='INSTAGRAM_LOGIN_REQUIRED')
              this.pause('Preparation paused. Check Instagram access and download limits before retrying.');
            return;
          }
          if (controller.signal.aborted) { this.store.interrupt(job.id,this.now()); return; }
          // Stopped while waiting: back in the queue, not a failure.
          if (error.requeue) { this.store.interrupt(job.id,this.now()); return; }
          // Cannot run today: back in the queue for a later batch, while the other posts carry on.
          if (error.setAside) { this.store.interrupt(job.id,this.now()); this.ids.delete(job.id); this.reason=error.message; return; }
          // The free Gemini limit is used up: put this post back and stop. The next run carries on from here.
          if (error.stopBatch) { this.store.interrupt(job.id,this.now()); this.pause(error.message); return; }
          if (error.retryAfterMs) this.pausedUntil = Math.max(this.pausedUntil,this.now()+Math.min(3600000,error.retryAfterMs));
          this.store.fail(job.id, error, this.now());if(this.store.get(job.id)?.status==='failed')this.finished.add(job.id);
        }).finally(() => {
          acquired();endTurn();endSummary();
          this.durations.push(this.now()-began);
          this.active.delete(job.id);this.steps.delete(job.id);
          if(this.running)this.tick();
          else if(!this.active.size){this.recordElapsed();this.onIdle?.();}
        });
    }
    // A retry queued by the owner while other posts finish belongs to the next batch.
    const pending=new Set([...this.ids].filter(id=>!this.finished.has(id)));
    if (!this.active.size && !this.store.hasReady(pending, now) && !this.store.hasWaiting(pending)) this.pause();
  }
  // Include a final in-flight download in the displayed time when Stop was pressed.
  recordElapsed(){
    if(this.startedAt==null)return;
    this.elapsedMs=this.now()-this.startedAt;
    // Keep the separate preparation time visible during the next analysis run.
    if(this.prepareOnly)this.lastPreparation={elapsedMs:this.elapsedMs,ready:this.preparedIds.size,total:this.ids.size};
  }
  pause(reason) {
    if(this.running)this.recordElapsed();
    if(reason)this.reason=reason;this.running = false; if (this.timer) clearInterval(this.timer); this.timer = undefined;for(const turn of this.turns.splice(0))turn.refuse();if(!this.active.size)this.onIdle?.(); }
  async stop() { this.pause(); for (const controller of this.active.values()) controller.abort(); while (this.active.size) await new Promise(r => setTimeout(r, 20)); }
  status() { return { unpreparedIds:this.prepareOnly?[...this.unpreparedIds]:[],lastPreparation:this.lastPreparation,prepareOnly:Boolean(this.prepareOnly), readyCount:this.preparedIds?.size||0,preparedIds:this.prepareOnly?[...this.preparedIds]:[],
    elapsedMs:this.running?this.now()-this.startedAt:this.elapsedMs||0,
    running: this.running, active: this.active.size, steps: Object.fromEntries(this.steps), batchSize: this.ids.size, concurrency: this.concurrency, maxBatch: 25, done:this.finished?.size||0, estimatedSecondsLeft:this.running?Math.ceil(((this.ids.size-(this.finished?.size||0))*/* Videos overlap, so the time per finished video is used, not each video's own length. */(this.durations?.length?(this.now()-this.startedAt)/this.durations.length:120)+Math.max(0,[...this.ids].filter(id=>!this.readyIds.has(id)&&!this.finished.has(id)).length-1)*this.minIntervalMs)/1000):0, etaIsEstimate:true, stopReason:this.reason||null }; }
}
