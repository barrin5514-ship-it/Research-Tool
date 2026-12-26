// Owner, 26 Dec 2026: a sent post must leave the Research Agent, every project needs send buttons, and fighting and workouts go to CoachLab.
// Made-up posts and a stand-in CoachLab; nothing is sent anywhere.
import test from 'node:test';
import assert from 'node:assert/strict';
import {LibraryStore} from '../src/store.mjs';
import {CoachlabSender} from '../src/coachlab-auto.mjs';
import {disciplineOf,techniquesOf} from '../src/coachlab.mjs';
import {isFightPost,suggestionReason,looksLikeFight} from '../public/destinations.mjs';
import {displayRoutes,projectVideoIdeas} from '../public/result-routing.mjs';
import {demoCounts,libraryView,videoStatus} from '../public/result-view.mjs';
import {lastRunOutcome} from '../public/last-run.mjs';
import {nextBatch} from '../public/batch-preview.mjs';
import {pickable} from '../public/handoff-view.mjs';
import {savedRecipes} from '../public/recipes.mjs';

const idea=(project,extra={})=>({title:'Post',summary:'A summary.',provenance:{provider:'deepseek'},recommendations:[{project,application:'Use it.'}],...extra});
function library(t,posts){
  const store=new LibraryStore(':memory:');t.after(()=>store.close());
  if(!store.projects().some(p=>p.name==='Martial Arts and Fitness'))store.saveProject({name:'Martial Arts and Fitness',description:'Fighting and workouts'});
  store.import(posts.map(([id,,collections=[]])=>({shortcode:id,url:'https://www.instagram.com/p/'+id+'/',title:id,collections})));
  for(const [id,result,,status='needs_analysis'] of posts)if(result)store.db.prepare('UPDATE videos SET status=?,result_json=? WHERE id=?').run(status,JSON.stringify(result),id);
  return store;
}
function sender(store,{reply=()=>Response.json({ok:true},{status:201}),now=()=>1e12}={}){const seen=[];return {seen,lab:new CoachlabSender({store,url:'https://coachlab.example',token:'k',now,remember:id=>store.recordDestinationFeedback({videoId:id,destination:'coachlab',action:'sent'}),fetcher:async(url,o)=>{const body=JSON.parse(o.body);seen.push(body);return reply(body);}})};}
const done=(store,id)=>store.db.prepare('INSERT OR REPLACE INTO reference_handoffs(code,record_json) VALUES(?,?)').run(id,JSON.stringify({code:id,status:'Done',savedAt:'2026-12-26T10:00:00Z'}));

test('a post sent to CoachLab or Personafy leaves every list, and Bring back returns it',async t=>{
  const store=library(t,[['lab1',idea('Martial Arts and Fitness')],['look1',idea('Personafy')],['tech1',idea('Tech')],['wait1',null],['food1',{...idea('New ideas'),recipe:{ingredients:['egg'],instructions:['fry'],fullRecipeShown:true}},['food']]]),{lab}=sender(store);
  const seen=()=>{const v=store.list(),r=displayRoutes(v,store.projects());return new Set([...r.matched,...r.research,...libraryView(v).videos,...nextBatch(v),...savedRecipes(v),...pickable(v,{sent:new Set()})].map(x=>x.id));};
  assert.equal(seen().size,5);
  await lab.send(['lab1']);for(const id of ['look1','wait1','food1'])done(store,id);
  assert.deepEqual([...seen()],['tech1']);
  assert.equal(demoCounts(store.list()).sent,4);assert.equal(videoStatus(store.get('lab1')),'Sent to CoachLab');assert.equal(lastRunOutcome(store.get('look1')).status,'Done · sent to Personafy');
  assert.equal(projectVideoIdeas(displayRoutes(store.list(),store.projects()).matched,store.projects().find(p=>p.name==='Personafy'),store.projects()).length,0);
  store.setSentChoice('look1','back');assert.ok(seen().has('look1'));
  store.setSentChoice('tech1','hide');assert.ok(!seen().has('tech1'));
});

test('any fighting or workout post is recognised, however it was filed',t=>{
  const store=library(t,[['a',idea('Martial Arts and Fitness')],['b',idea('New ideas',{destinations:{coachlab:{suggested:true,reason:'A clinch.'}}})],['c',idea('New ideas'),['bjj']],['d',{summary:'Skipped',skipReason:'visual_reference'},['bjj'],'skipped'],['e',null,['bjj']],['f',idea('Tech')],['g',idea('New ideas',{summary:'A grappling drill for beginners.'})]]);
  const is=id=>isFightPost(store.get(id),store.projects());
  assert.deepEqual(['a','b','c','d','e','f','g'].map(is),[true,true,true,false,false,false,false]);
  assert.equal(looksLikeFight(store.get('g')),true);assert.match(suggestionReason(store.get('g'),'coachlab',store.projects()),/Mentions/);assert.equal(suggestionReason(store.get('f'),'coachlab',store.projects()),'');
});

test('fighting posts go to CoachLab by themselves, once, and never against the owner\'s choice',async t=>{
  const store=library(t,[['a',idea('Martial Arts and Fitness')],['b',idea('New ideas'),['counters and combos']],['no',idea('Martial Arts and Fitness')],['f',idea('Tech')],['g',idea('New ideas',{summary:'A boxing tip.'})]]),{lab,seen}=sender(store);
  store.recordDestinationFeedback({videoId:'no',destination:'coachlab',action:'not_coachlab'});
  assert.equal(await lab.tick(),2);assert.equal(await lab.tick(),0);
  assert.deepEqual(seen.map(b=>b.url.split('/').at(-2)).sort(),['a','b']);
  lab.setAuto(false);store.db.exec('DELETE FROM coachlab_sends');assert.equal(await lab.tick(),0);
});

test('a skipped post, or one waiting to be analyzed again, is never sent with its old placeholder text',async t=>{
  const skipped={summary:'Skipped: visual reference',skipReason:'visual_reference',destinations:{coachlab:{suggested:true,reason:'A drill.'}}};
  const store=library(t,[['a',skipped,['bjj'],'skipped'],['b',skipped,['bjj'],'pending'],['c',idea('Martial Arts and Fitness'),[],'pending']]),{lab,seen}=sender(store);
  assert.equal(await lab.tick(),0);assert.match((await lab.send(['a','b'])).message,/Analyze this post first/);assert.equal(seen.length,0);
});

test('a failed send stays visible with its reason, stops the run, and is tried again after an hour',async t=>{
  let clock=1e12,down=true;const store=library(t,[['a',idea('Martial Arts and Fitness')],['b',idea('Martial Arts and Fitness')]]),{lab,seen}=sender(store,{now:()=>clock,reply:()=>down?Response.json({error:'Asleep.'},{status:503}):Response.json({ok:true})});
  await lab.tick();assert.equal(seen.length,1);assert.equal(store.coachlabSends()[0].reason,'Asleep.');assert.equal(store.list().filter(v=>v.sentTo).length,0);
  await lab.tick();await lab.tick();assert.equal(seen.length,2,'each failed post waits an hour');
  down=false;clock+=3600001;assert.equal(await lab.tick(),2);
});

test('the send button also takes posts that were not matched to Martial Arts, and explains what it cannot send',async t=>{
  const store=library(t,[['a',idea('Tech')],['raw',null]]),{lab}=sender(store);
  const out=await lab.send(['a','raw']);assert.equal(out.sent,1);assert.match(out.message,/1 not sent: Analyze this post first/);
  await assert.rejects(new CoachlabSender({store}).send(['a']),/not connected/);
});

test('kickboxing is not filed as boxing, and techniques are whole words',()=>{
  assert.equal(disciplineOf('Dutch kickboxing drill'),'Muay Thai');assert.equal(disciplineOf('A boxing drill'),'Boxing');
  assert.equal(techniquesOf('A hip throw across the mat'),'');assert.equal(techniquesOf('Two jabs and a cross'),'jab, cross');
});

test('garbled emoji from the Instagram export are repaired, and good text is left alone',async()=>{
  const {repairText}=await import('../src/repair-text.mjs');const broken=text=>Buffer.from(text,'utf8').toString('latin1');
  assert.equal(repairText(broken('Knee drill 👊 é')),'Knee drill 👊 é');assert.equal(repairText(broken('⚠️ Sweep').replace(/\u00a0/g,' ')),'⚠️ Sweep');
  assert.equal(repairText(broken('Hook 👊').slice(0,-1)),'Hook');
  for(const good of ['Digite: Bóra 👇🏼','Café à la carte','Açaí “bowl”',null])assert.equal(repairText(good),good);
});
test('ticking a suggestion turns its Send button on straight away',async()=>{
  const {readFile}=await import('node:fs/promises');
  assert.match(await readFile(new URL('../public/app.js',import.meta.url),'utf8'),/meta\.selected\.delete\(video\.id\);syncDestinationButton\(kind\);\}/);
});

test('a post put back with "Not reference" opens its own page and can be run, instead of pointing to a result it does not have',async()=>{
  const {postDestination,hasFinishedResult}=await import('../public/post-view.mjs');
  const post=(status,result)=>({id:'a',status,title:'Drill',collections:['bjj'],result});
  const waiting=post('pending',{summary:'Skipped: visual reference',skipReason:'visual_reference'});
  assert.equal(postDestination(waiting).type,'detail');assert.equal(hasFinishedResult(waiting),false);
  assert.equal(postDestination(post('needs_analysis',{summary:'A drill.'})).type,'result');assert.equal(hasFinishedResult(post('needs_analysis',{summary:'A drill.'})),true);
});
