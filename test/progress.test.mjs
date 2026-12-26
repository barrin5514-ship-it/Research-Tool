// Owner, 26 Dec 2026: show how far the analysis and the sending are, from 0 to 100.
import test from 'node:test';
import assert from 'node:assert/strict';
import {stepProgress,nextStep,batchPercent,progressRows,justSent} from '../public/progress.mjs';
import {LibraryStore} from '../src/store.mjs';
import {ResearchQueue} from '../src/queue.mjs';
test('the bar only moves forward through the steps and never says 100 before the post is saved',()=>{
  let now=0,step=null,last=-1;
  for(const name of ['waiting','download','pageRead','waiting','prepare','gemini','backup','summary']){step=nextStep(step,name,now);for(let i=0;i<40;i++){const p=stepProgress(step,now).percent;assert.ok(p>=last&&p<100,name+' '+p);last=p;now+=5000;}}
  assert.ok(last>=95);assert.equal(stepProgress(nextStep(null,'gemini',0),0).text,'Gemini is watching');
});
test('a batch counts finished posts and partly finished ones',()=>{
  assert.equal(batchPercent({done:5,batchSize:10}),50);assert.equal(batchPercent({done:10,batchSize:10}),100);
  const p=batchPercent({done:5,batchSize:10,steps:{a:nextStep(null,'summary',0)}},0);assert.equal(p,58);assert.equal(batchPercent({}),0);
});
test('one bar for each kind of work, and none when nothing runs',()=>{
  assert.deepEqual(progressRows({queue:{},referenceHandoff:{running:false,queued:[]}}),[]);
  const rows=progressRows({videos:[{id:'a',title:'Left hook'}],queue:{running:true,active:1,done:1,batchSize:4,steps:{a:nextStep(null,'gemini',0)}},referenceHandoff:{running:true,progress:{tried:1,total:4,code:'a',since:0}}},0,{done:3,total:4});
  assert.deepEqual(rows.map(r=>[r.id,r.percent]),[['batch',31],['post-a',26],['personafy',25],['coachlab',75]]);assert.equal(rows[1].title,'Left hook');
  assert.equal(progressRows({queue:{},referenceHandoff:{queued:['x','y']}})[0].text,'2 posts start when the current work ends');
});
test('a post that was just sent is announced once',()=>{
  const v=(id,sentTo)=>({id,sentTo});
  assert.deepEqual(justSent([v('a',null),v('b',{to:'CoachLab'}),v('c',{to:'Personafy',pending:true}),v('d',null)],[v('a',{to:'CoachLab'}),v('b',{to:'CoachLab'}),v('c',{to:'Personafy'}),v('d',{to:'hidden'}),v('new',{to:'CoachLab'})]).map(x=>x.id),['a','c']);
  assert.deepEqual(justSent(undefined,[v('a',{to:'CoachLab'})]),[]);
});
test('the queue reports the step of each post while it runs, and forgets it afterwards',async t=>{
  const store=new LibraryStore(':memory:');t.after(()=>store.close());store.import([{shortcode:'One1',url:'https://www.instagram.com/p/One1/',title:'One',collections:[]}]);
  let seen,queue;await new Promise(done=>{queue=new ResearchQueue(store,async(job,signal,{onStep})=>{onStep('download');onStep('gemini');seen=queue.status().steps;return {status:'completed',result:{summary:'x'}};},{minIntervalMs:0});queue.onIdle=done;queue.start(1);});
  assert.equal(seen.One1.name,'gemini');assert.equal(seen.One1.reached,26);assert.deepEqual(queue.status().steps,{});await queue.stop();
});
