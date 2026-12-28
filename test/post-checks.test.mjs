import {mkdtemp,rm,readdir,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {thumbnailName} from '../src/thumbnails.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {LibraryStore} from '../src/store.mjs';
import {verifyPosts} from '../src/post-checks.mjs';
import {pickable} from '../public/handoff-view.mjs';

// Keep every check offline and prove that an ambiguous page never hides a post.
function setup(t){
  const store=new LibraryStore(':memory:');
  t.after(()=>store.close());
  store.import([{shortcode:'Check01',title:'My saved post',url:'https://www.instagram.com/p/Check01/',collections:['Tech']}]);
  store.setPostCheck('Check01','review');
  return store;
}
const removed={code:'POST_UNAVAILABLE',removalNotice:true};
test('two explicit notices hide a post from both picker and queue until restored',async t=>{
  const store=setup(t);
  let count=0;
  await verifyPosts({store,wait:async()=>{},browser:{referenceMetadata:async()=>{count++;throw removed;}}});
  assert.equal(count,2);
  assert.equal(store.list().length,0);
  assert.equal(store.claim(),undefined);
  assert.equal(store.postChecks()[0].state,'trash');
  store.restorePost('Check01');
  assert.equal(store.claim().title,'My saved post');
});
test('a redirect, challenge or live post after one removal notice never counts as deletion',async t=>{
  const store=setup(t);
  for(const second of [{code:'POST_UNAVAILABLE'},{safetyStop:true},{itemList:{items:[{}]}}]){
    let first=true;
    const result=await verifyPosts({store,wait:async()=>{},browser:{referenceMetadata:async()=>{
      if(first){first=false;throw removed;}
      if(second.itemList)return second;
      throw second;
    }}});
    assert.equal(Boolean(result.stopped),Boolean(second.safetyStop));
    assert.equal(store.list().length,1);
  }
  assert.equal(store.postChecks()[0].state,'available');
});
test('photo suggestions stay optional and already sent posts stay out',()=>{
  const posts=['video','photo','sent'].map(id=>({id,url:'example',result:{extraction:{photoOnly:id!=='video'}}}));
  assert.deepEqual(pickable(posts,{sent:new Set(['sent'])}).map(x=>x.id),['photo','video']);
});

// The exact page must show a removal notice while the signed-in navigation is present.
test('only a signed-in removal message on the requested path counts as evidence',async()=>{
  const {readSavedPage}=await import('../src/saved-page.mjs');
  for(const path of ['/p/Check01/','/other/']){
    const cdp={on:()=>()=>{},send:async(method)=>{
      if(method==='Runtime.evaluate')return {result:{value:{path,signedIn:true,article:false,text:'This post has been removed.'}}};
      return {};
    }};
    await assert.rejects(readSavedPage({profile:'test',postUrl:'https://www.instagram.com/p/Check01/',wait:async()=>{},startBrowser:async()=>({cdp,stop:async()=>{}})}),
      error=>error.code==='POST_UNAVAILABLE'&&Boolean(error.removalNotice)===(path==='/p/Check01/'));
  }
});

// Manual Trash is allowed for unsent rows only. A stale selection cannot partly hide a group.
test('manual handoff Trash is atomic, stops queued sends and restores the original record',t=>{
  const store=setup(t);
  for(const [code,status] of [['Check01','Failed'],['Second','Incomplete'],['Sent','Done']]){
    store.db.prepare('INSERT INTO reference_handoffs VALUES(?,?)').run(code,JSON.stringify({code,status,reason:'Instagram redirected this link.'}));
  }
  store.setSetting('personafy-waiting',['Check01','Second','Other']);
  assert.throws(()=>store.trashHandoffs(['Check01','Sent']),/list changed/);
  assert.equal(store.get('Check01').title,'My saved post');
  assert.equal(store.trashHandoffs(['Check01','Second','Check01']),2);
  assert.equal(store.get('Check01'),undefined);
  assert.equal(store.postChecks().filter(r=>r.state==='trash').length,2);
  assert.deepEqual(store.setting('personafy-waiting'),['Other']);
  store.restorePost('Check01');
  assert.equal(store.get('Check01').title,'My saved post');
  assert.deepEqual(store.setting('personafy-waiting'),['Other']);
  assert.equal(store.db.prepare('SELECT count(*) n FROM reference_handoffs').get().n,3);
});
test('a running post cannot be manually trashed',t=>{
  const store=setup(t);
  store.claim();
  store.db.prepare('INSERT INTO reference_handoffs VALUES(?,?)').run('Check01',JSON.stringify({code:'Check01',status:'Failed'}));
  assert.throws(()=>store.trashHandoffs(['Check01']),/list changed/);
  assert.equal(store.get('Check01').status,'running');
});

// Skip the five extra sleeps only on a clear error screen. It is still inconclusive.
test('an unavailable page is checked once and a slow page gets all retries',async()=>{
  const {readSavedPage}=await import('../src/saved-page.mjs');
  for(const text of ["Sorry, this page isn't available.",'']){
    let looks=0;
    const cdp={on:()=>()=>{},send:async(method,params)=>{
      if(method!=='Runtime.evaluate')return {};
      const value=params.expression.includes('application/json')?(looks++,[]):{path:'/p/Test01/',article:false,text};
      return {result:{value}};
    }};
    const page=readSavedPage({postUrl:'https://www.instagram.com/p/Test01/',wait:async()=>{},startBrowser:async()=>({cdp,stop:async()=>{}})});
    if(text)await assert.rejects(page,error=>error.code==='POST_UNAVAILABLE'&&!error.removalNotice);
    else await page;
    assert.equal(looks,text?1:6);
  }
});

// Simulate one signed-in page load at a time without contacting Instagram.
test('verification saves only a matching missing cover and leaves availability independent of image errors',async t=>{
  const store=setup(t);
  const thumbnailRoot=await mkdtemp(join(tmpdir(),'verify-cover-'));
  t.after(()=>rm(thumbnailRoot,{recursive:true,force:true}));
  const jpeg=Buffer.from([255,216,1,255,217]);
  const page={itemList:{code:'Other',items:[{}]},thumbnailSource:'cover',thumbnailBase64:jpeg.toString('base64')};
  const requests=[];
  const browser={referenceMetadata:async(url,options)=>{requests.push(options.keepCover);return page;}};
  const check=(prepareThumbnail=async bytes=>bytes)=>verifyPosts({store,browser,thumbnailRoot,ids:['Check01'],prepareThumbnail});
  await check();
  assert.equal(store.postChecks()[0].state,'review');
  page.itemList.code='Check01';
  assert.match((await check(async()=>{throw Error('Dark image');})).message,/Available 1/);
  page.thumbnailSource='article';
  await check();
  assert.deepEqual(await readdir(thumbnailRoot),[]);
  page.thumbnailSource='cover';
  await check();
  page.thumbnailBase64=Buffer.from([255,216,2,255,217]).toString('base64');
  await check();
  assert.deepEqual(requests,[true,true,true,true,false]);
  assert.deepEqual(await readFile(join(thumbnailRoot,thumbnailName('Check01'))),jpeg);
});

// A delayed page response cannot undo a manual decision made during verification.
test('manual trash wins while the Instagram page is loading',async t=>{
  const store=setup(t);
  await verifyPosts({store,browser:{referenceMetadata:async()=>{
    store.setPostCheck('Check01','trash');
    return {itemList:{items:[{}]}};
  }}});
  assert.equal(store.postChecks()[0].state,'trash');
});
