// These tests use an empty in-memory library and stand-in responses. No external sends.
import test from 'node:test';
import assert from 'node:assert/strict';
import {LibraryStore} from '../src/store.mjs';
import {verifyPosts} from '../src/post-checks.mjs';
import {CoachlabSender} from '../src/coachlab-auto.mjs';
import {subject,excludedPost,filedUnder} from '../public/library-routing.mjs';
import {suggestionReason} from '../public/destinations.mjs';
import {demoCounts} from '../public/result-view.mjs';

function library(t){
 const db=new LibraryStore(':memory:');
 t.after(()=>db.close());
 db.import(['Test123','Test456'].map(shortcode=>({shortcode,title:'Saved workout',url:'https://www.instagram.com/p/'+shortcode+'/',collections:['reference']})));
 return db;
}
test('file excluded links in any active project without changing queue eligibility',t=>{
 const db=library(t),id='Test123',folder='project:'+db.activeProjects()[0].id;
 const all=db.list();
 assert.equal(all.filter(v=>excludedPost(v,[])).length,demoCounts(all,[]).excluded);
 db.organize([id],folder);
 assert.equal(filedUnder(db.get(id),db.setting('library-files')),folder);
 assert.ok(db.isExcluded(db.get(id)));
 assert.equal(db.get(id).result,null);
 assert.throws(()=>db.organize([id],'project:noSuchProject'));
 assert.throws(()=>db.organize([id,'unknown'],'trash'));
 assert.ok(db.get(id));
 db.setSetting('personafy-waiting',[id]);
 db.organize([id],'trash');
 assert.equal(db.get(id),undefined);
 db.restorePost(id);
 assert.deepEqual(db.setting('personafy-waiting'),[]);
 assert.equal(filedUnder(db.get(id),db.setting('library-files')),folder);
});
test('food and training take priority over Personafy even for photo sets',()=>{
 for(const [title,expected] of [['Easy dinner recipes','food'],['Boxing combinations','coachlab']]){
   const v={title,collections:['reference'],result:{extraction:{photoOnly:true},destinations:{personafyReference:{suggested:true}}}};
   assert.equal(subject(v),expected);
   assert.equal(suggestionReason(v,'personafy_reference'),'');
 }
});
test('CoachLab permits explicitly selected links only and does not resend duplicates',async t=>{
 const store=library(t),requests=[];
 const sender=new CoachlabSender({store,url:'https://example.invalid',token:'fixture',fetcher:async(url,options)=>{
   requests.push(JSON.parse(options.body));return Response.json({});
 }});
 assert.equal((await sender.send(['Test123'])).sent,0);
 await sender.send(['Test123'],true);
 await sender.send(['Test123'],true);
 assert.equal(requests.length,1);
 assert.match(requests[0].summary,/No analysis yet/);
 assert.equal(store.get('Test123').result,null);
});
test('two identical private notices are needed and a restored post keeps its original data',async t=>{
 const store=library(t),id='Test123';
 const notice={code:'POST_UNAVAILABLE',privateNotice:true};
 for(const second of [{...notice,redirected:true},{code:'POST_UNAVAILABLE',removalNotice:true},notice]){
   const responses=[notice,second];
   await verifyPosts({store,ids:[id],browser:{referenceMetadata:async()=>{throw responses.shift();}},wait:async()=>{}});
   assert.equal(!store.get(id),second===notice);
 }
 store.restorePost(id);
 assert.equal(store.get(id).title,'Saved workout');
});

// An unrelated profile or login prompt must never cause a private-link decision.
test('private evidence requires the exact signed-in post address and no visible post',async()=>{
 const {readSavedPage}=await import('../src/saved-page.mjs');
 for(const flags of [{},{signedIn:false},{path:'/account/'},{article:true}]){
   const cdp={on:()=>()=>{},send:async(method,params)=>{
     if(method!=='Runtime.evaluate')return {};
     const value=params.expression.includes('application/json')?[]:{path:'/p/Test123/',text:'This account is private',signedIn:true,article:false,...flags};
     return {result:{value}};
   }};
   let notice=false;
   try{await readSavedPage({postUrl:'https://www.instagram.com/p/Test123/',wait:async()=>{},startBrowser:async()=>({cdp,stop:async()=>{}})});}
   catch(error){notice=Boolean(error.privateNotice);}
   assert.equal(notice,Object.keys(flags).length===0);
 }
});
