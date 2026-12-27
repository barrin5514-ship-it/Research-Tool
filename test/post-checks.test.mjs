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
