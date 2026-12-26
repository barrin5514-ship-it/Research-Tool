// Owner, 25 Dec 2026: older reference posts must really reach Personafy, and one bad post must never switch the hand-off off.
// Everything here uses made-up posts and a temporary folder. Instagram, Personafy and the AI services are never contacted.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,mkdir,stat} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {LibraryStore} from '../src/store.mjs';
import {ReferenceHandoff,OLDER_GAP_MS,OLDER_LIMIT} from '../src/reference-handoff.mjs';
import {SavedSync,collectSaved} from '../src/saved-sync.mjs';
import {acquireReference} from '../src/reference-acquisition.mjs';
import {ResearchQueue} from '../src/queue.mjs';
import {createApp} from '../src/server.mjs';

const post=(code,collections=[])=>({shortcode:code,url:'https://www.instagram.com/p/'+code+'/',title:'Instagram post',collections});
const visual={status:'skipped',result:{summary:'Skipped: visual reference',skipReason:'visual_reference',classificationReason:'Posing only.'}};

// good: codes with a real copy in the pretend Personafy. listed: codes it only knows as a link.
async function setup(t,{good=[],listed=[],fail=()=>null,collect=async()=>({items:[]}),library=[]}={}){
  const root=await mkdtemp(join(tmpdir(),'older-references-'));
  const store=new LibraryStore(':memory:');
  t.after(async()=>{store.close();await rm(root,{recursive:true,force:true});});
  store.import(library.map(code=>post(code,['reference'])));
  const sent=[],waits=[];
  const handoff=new ReferenceHandoff({store,root:join(root,'handoff'),
    browser:{collectSaved:collect},
    audit:async()=>({database:'fixture',mediaRoot:'fixture',checkedAt:'2026-12-25T00:00:00Z',posts:[...good.map(code=>({code,good:true})),...listed.map(code=>({code,good:false}))]}),
    wait:async ms=>{waits.push(ms);},
    validate:async path=>({kind:'image',extension:'png',bytes:(await stat(path)).size,width:8,height:8,durationSeconds:null}),
    acquire:async(record,{directory})=>{
      sent.push(record.code);
      const problem=fail(record.code);if(problem)throw problem;
      const path=join(directory,'picture.source');await writeFile(path,'picture of '+record.code);
      return {files:[{path,position:1,full:true}],expected:1,complete:true,method:'fixture',meta:{caption:'Made up',postedAt:null}};
    }});
  return {root,store,handoff,sent,waits};
}
async function sendOlder(handoff){const answer=await handoff.sendOlder();await handoff.finished;return answer;}

// Part 1, point 1.
test('a post is handled only when Personafy has a good copy or our own hand-off is really Done',async t=>{
  const x=await setup(t,{library:['Never','LinkOnly','InPersonafy'],good:['InPersonafy'],listed:['LinkOnly']});
  // What earlier versions saved: every reference post, whether or not it was ever sent.
  x.store.setSetting('reference-handoff-baseline',{createdAt:'2026-12-20T00:00:00Z',codes:['Never','LinkOnly','InPersonafy'],activated:true});
  x.store.setSetting('reference-handoff-handled',{codes:['Never','LinkOnly','InPersonafy']});
  x.handoff.configure(true);
  await x.handoff.personafy();
  assert.deepEqual([...x.handoff.handledCodes()],['InPersonafy']);
  assert.deepEqual((await x.handoff.olderPosts()).map(p=>p.code).sort(),['LinkOnly','Never']);
  // A send that is recorded as Done but whose file is gone is not handled either.
  await sendOlder(x.handoff);
  assert.ok(x.handoff.handledCodes().has('Never'));
  await rm(join(x.root,'handoff','Never'),{recursive:true});
  await x.handoff.status();
  assert.ok(!x.handoff.handledCodes().has('Never'));
  assert.deepEqual((await x.handoff.olderPosts()).map(p=>p.code),['Never']);
});

// Part 1, points 2 and 3.
test('the older-posts list comes from the library, with visual references, and without posts marked Not reference',async t=>{
  const x=await setup(t,{library:['Ref','NotRef','Overruled','InPersonafy'],good:['InPersonafy']});
  x.store.import([post('Posing',['Tech']),post('PosingNo'),post('Ordinary',['Tech'])]);
  x.store.finish('Posing',visual);x.store.finish('PosingNo',visual);
  for(const videoId of ['NotRef','PosingNo'])x.store.recordDestinationFeedback({videoId,destination:'personafy_reference',action:'not_reference'});
  x.store.overrideReference('Overruled');
  await x.handoff.personafy();
  assert.deepEqual((await x.handoff.olderPosts()).map(p=>p.code).sort(),['Posing','Ref']);
  assert.equal((await x.handoff.status()).older.count,2);
});

test('older references go at most 30 per run, 20 seconds apart, and the next run carries on',async t=>{
  const library=Array.from({length:35},(_,i)=>'Old'+String(i).padStart(2,'0'));
  const x=await setup(t,{library});
  assert.equal(OLDER_LIMIT,30);assert.equal(OLDER_GAP_MS,20_000);
  // Works while the automatic hand-off is off, and does not switch it on.
  await sendOlder(x.handoff);
  assert.equal(x.sent.length,30);
  assert.deepEqual(x.waits,Array(29).fill(20_000));
  assert.equal(x.handoff.settings().enabled,false);
  assert.match(x.handoff.settings().message,/30 of 30 sent.*5 older/);
  await sendOlder(x.handoff);
  assert.equal(x.sent.length,35);assert.equal(new Set(x.sent).size,35,'no post is sent twice');
  await assert.rejects(x.handoff.sendOlder(),/No older reference posts/);
});

test('Stop ends an older-posts run, and pressing the button again resumes it',async t=>{
  const x=await setup(t,{library:['A01','A02','A03','A04']});
  x.handoff.wait=async()=>{if(x.sent.length===2)x.handoff.stop();};
  await sendOlder(x.handoff);
  assert.equal(x.sent.length,2);assert.match(x.handoff.settings().message,/Stop was pressed/);
  await sendOlder(x.handoff);
  assert.equal(new Set(x.sent).size,4);assert.equal(x.sent.length,4);
});

test('posts that failed before wait behind posts that were never tried',async t=>{
  let broken=true;
  const x=await setup(t,{library:['Bad','Fine'],fail:code=>broken&&code==='Bad'?Error('Download failed'):null});
  await sendOlder(x.handoff);
  assert.equal((await x.handoff.status()).older.failedBefore,1);
  x.store.import([post('Newer',['reference'])]);
  assert.deepEqual((await x.handoff.olderPosts()).map(p=>p.code),['Newer','Bad']);
  broken=false;await sendOlder(x.handoff);
  assert.equal((await x.handoff.status()).older.count,0);
});

test('an automatic check leaves older posts for the button and still sends a new one',async t=>{
  let questions;
  const x=await setup(t,{library:['Old'],collect:async({known,skip})=>{questions=[known('Old'),known('Fresh'),Boolean(skip?.('Old'))];return {items:[post('Fresh')]};}});
  x.handoff.configure(true);await x.handoff.sync();
  assert.deepEqual(x.sent,['Fresh']);assert.deepEqual(questions,[true,false,false],'the scan stops at a post the library already has');
  assert.equal((await x.handoff.status()).older.count,1);
});

// Part 1, point 4.
test('a post classified as a visual reference is queued for the hand-off only while it is on',async t=>{
  const x=await setup(t);
  x.store.import([post('WhileOff'),post('WhileOn'),post('NotRef')]);
  x.store.recordDestinationFeedback({videoId:'NotRef',destination:'personafy_reference',action:'not_reference'});
  x.store.finish('WhileOff',visual);
  x.handoff.configure(true);
  x.store.finish('WhileOn',visual);x.store.finish('NotRef',visual);
  assert.deepEqual(x.handoff.rows().map(r=>r.code),['WhileOn']);
  assert.deepEqual(x.sent,[],'queued, not sent on the spot');
  await x.handoff.sync();
  assert.deepEqual(x.sent,['WhileOn']);
});

test('a reference post first seen by the general check is queued for the hand-off',async t=>{
  const x=await setup(t);x.handoff.configure(true);
  const sync=new SavedSync({store:x.store,handoff:x.handoff,browser:{collectSaved:async()=>({items:[post('Late',['reference']),post('Plain')]})}});
  sync.configure({enabled:true,frequency:1});await sync.tick();
  assert.deepEqual(x.handoff.rows().map(r=>r.code),['Late']);
});

test('posts in "reference" never reach Gemini or DeepSeek, even if that collection is no longer excluded',async t=>{
  const x=await setup(t,{library:['Ref']});
  x.store.setCollectionExcluded('reference',false);
  assert.equal(x.store.isExcluded(x.store.get('Ref')),true);
  // The owner's own "Not reference" still wins.
  x.store.overrideReference('Ref');assert.equal(x.store.isExcluded(x.store.get('Ref')),false);
});

// Part 1, point 5.
test('one bad post or an unreadable page leaves the hand-off and auto-sync on',async t=>{
  const x=await setup(t,{collect:async()=>({items:[post('Bad'),post('Good')]}),fail:code=>code==='Bad'?Error('Download failed'):null});
  x.store.setSetting('saved-sync',{enabled:true,frequency:1});
  x.handoff.configure(true);await x.handoff.sync();
  assert.deepEqual(x.sent,['Bad','Good']);assert.equal(x.handoff.settings().enabled,true);
  x.handoff.browser.collectSaved=async()=>{throw Error('Signed-in Saved page link was not found.');};
  await x.handoff.sync();
  assert.equal(x.handoff.settings().enabled,true);assert.equal(x.store.setting('saved-sync',{}).enabled,true);
  assert.match(x.handoff.settings().message,/could not finish.*Saved page.*still on/i);
  assert.equal((await x.handoff.status()).offReason,null);
});

test('an Instagram login or security warning switches both off, and the reason is shown',async t=>{
  const warned=()=>collectSaved({known:()=>false,scroll:async()=>{},wait:async()=>{},snapshot:async()=>({savedPage:true,links:[],text:'Try again later'})});
  const x=await setup(t,{collect:warned});
  x.store.setSetting('saved-sync',{enabled:true,frequency:1});
  assert.match((await x.handoff.status()).offReason,/not been switched on/);
  x.handoff.configure(true);await x.handoff.sync();
  const state=await x.handoff.status();
  assert.equal(state.enabled,false);assert.match(state.offReason,/security check/i);
  assert.equal(x.store.setting('saved-sync',{}).enabled,false);
  x.handoff.configure(true);assert.equal((await x.handoff.status()).offReason,null);
  x.handoff.configure(false);assert.match((await x.handoff.status()).offReason,/You switched it off/);
});

test('the general check stays on after an ordinary problem and goes off after a warning',async t=>{
  const x=await setup(t);let problem=Error('Saved page timed out.'),now=1000;
  const sync=new SavedSync({store:x.store,now:()=>now,browser:{collectSaved:async()=>{throw problem;}}});
  sync.configure({enabled:true,frequency:1});await sync.tick();
  assert.equal(sync.settings().enabled,true);assert.ok(sync.settings().nextCheck>now,'it waits for the next scheduled check');
  now=sync.settings().nextCheck;problem=Object.assign(Error('Instagram access check.'),{safetyStop:true});await sync.tick();
  assert.equal(sync.settings().enabled,false);
});

test('a refused file or a Cobalt refusal is that post\'s problem, but "too many requests" is a warning',async t=>{
  const x=await setup(t);const directory=join(x.root,'work');await mkdir(directory);
  const list={itemList:{items:[{position:1,kind:'image',url:'https://cdn.example/a.jpg'}]}};
  const attempt=(status,fetcher=async()=>Response.json({status:'error',error:{code:'error.api.rate_exceeded'}}))=>acquireReference({url:post('One').url},{directory,browser:{referenceMetadata:async()=>list},fetcher,publicFetcher:async()=>({status,headers:{},bytes:Buffer.alloc(0)})});
  const refused=await attempt(403);assert.equal(refused.complete,false);assert.equal(refused.files.length,0);
  await assert.rejects(attempt(429),error=>error.safetyStop===true);
});

// The page: the count is shown first, and nothing is sent without a confirmed press.
test('the older-posts button needs a confirmed press and reports the count',async t=>{
  const x=await setup(t,{library:['OldOne','OldTwo']});
  const queue=new ResearchQueue(x.store,async()=>({status:'needs_analysis',result:{}}));
  const server=createApp({store:x.store,queue,browserSession:{status:async()=>({}),collectSaved:async()=>({items:[]})},handoffOptions:{root:x.handoff.root,audit:x.handoff.audit,acquire:x.handoff.acquire,validate:x.handoff.validate,wait:async()=>{}}});
  await new Promise(r=>server.listen(0,'127.0.0.1',r));
  try{
    const base='http://127.0.0.1:'+server.address().port,state=()=>fetch(base+'/api/state').then(r=>r.json()),first=await state();
    const send=body=>fetch(base+'/api/reference-handoff/older',{method:'POST',headers:{origin:base,'content-type':'application/json','x-research-token':first.csrf},body:JSON.stringify(body)});
    assert.equal(first.referenceHandoff.older.count,2);
    assert.equal((await send({})).status,400);assert.deepEqual(x.sent,[]);
    const answer=await (await send({confirmed:true})).json();assert.match(answer.message,/2 .*No AI calls/);
    for(let i=0;i<200&&(await state()).referenceHandoff.running;i++)await new Promise(r=>setTimeout(r,10));
    assert.equal((await state()).referenceHandoff.older.count,0);assert.equal(x.sent.length,2);
  }finally{await server.maintenanceClose();server.closeAllConnections();await new Promise(r=>server.close(r));}
});

test('the page wording gives the count, the pace and the limit of one press',async()=>{
  const {olderView}=await import('../public/handoff-view.mjs');
  const view=olderView({count:35,failedBefore:2,perRun:30,gapSeconds:20});
  assert.match(view.text,/^35 older reference posts are waiting.* 2 of them failed before/);
  assert.match(view.confirm,/Send 30 of 35 .* 20 seconds apart\? It takes at least 10 minutes\. No AI calls/);
  assert.equal(view.disabled,false);
  assert.equal(olderView({count:0}).disabled,true);
  assert.equal(olderView({count:3},{running:true}).disabled,true);
});
