// Simulate days of checks without waiting a week or contacting Instagram.
import test from 'node:test';
import assert from 'node:assert/strict';
import {LibraryStore} from '../src/store.mjs';
import {verifyPosts} from '../src/post-checks.mjs';
import {decision,embedImage,publicPreview} from '../src/availability.mjs';
const day=86400000;
function setup(t){
  const store=new LibraryStore(':memory:');
  t.after(()=>store.close());
  store.import([{shortcode:'Test123',title:'Instagram post from @owner',url:'https://www.instagram.com/p/Test123/',collections:[]}]);
  store.setPostCheck('Test123','review');
  const browser={referenceMetadata:async()=>{throw {code:'POST_UNAVAILABLE'};}};
  const run=(days,extra={})=>verifyPosts({store,browser,ids:['Test123'],advanced:true,now:()=>day*(1+days),
    preview:async()=>null,wait:async n=>assert.equal(n,20000),...extra});
  return {store,browser,run};
}
test('distinct day 1, 3, 7 checks archive and later recover without deleting data',async t=>{
  const {store,browser,run}=setup(t);
  for(const [when,next] of [[0,1],[0,1],[1,3],[3,7],[7,14]]){
    await run(when);
    const row=store.postChecks()[0];
    assert.equal(row.state,when===7?'archived':'review');
    assert.equal(row.next,(next+1)*day);
  }
  assert.equal(store.list().length,0);
  assert.equal(store.claim(),undefined);
  browser.referenceMetadata=async()=>({itemList:{code:'Test123',items:[{}]}});
  await run(14);
  assert.equal(store.list().length,1);
  assert.equal(store.postChecks()[0].next,null);
});
test('a trusted private creator is hidden and can be restored without a send',async t=>{
  const {store,browser,run}=setup(t);
  browser.creatorStatus=async name=>{assert.equal(name,'owner');return 'private';};
  await run(0);
  assert.equal(store.get('Test123'),undefined);
  assert.equal(store.postChecks()[0].state,'private');
  store.restorePost('Test123');
  assert.ok(store.get('Test123'));
  assert.equal(store.postChecks()[0].next,null);
});
test('two removal notices are checked against public evidence and safety stops preserve the row',async t=>{
  const {store,browser,run}=setup(t);
  let visits=0;
  browser.referenceMetadata=async()=>{visits++;throw {code:'POST_UNAVAILABLE',removalNotice:true};};
  await run(0,{preview:async()=>Buffer.from('cover')});
  assert.equal(visits,2);
  assert.equal(store.postChecks()[0].state,'available');
  const stop=await run(1,{preview:async()=>{throw {safetyStop:true};}});
  assert.ok(stop.stopped);
  assert.equal(store.postChecks()[0].state,'available');
  await run(2);
  assert.equal(store.postChecks()[0].state,'trash');
});
test('embed accepts only a matching media link and stops on warnings',async()=>{
  const tag='<a class="EmbeddedMedia" href="https://www.instagram.com/p/Test123/"><img class="EmbeddedMediaImage" src="https://cdninstagram.com/img?a=1&amp;b=2"></a>';
  assert.equal(embedImage(tag,'Test123'),'https://cdninstagram.com/img?a=1&b=2');
  for(const bad of [tag.replace('Test123','Another'),tag.replace('cdninstagram.com','fake.test'),'<script>'+tag+'</script>',tag.replace('EmbeddedMediaImage','Avatar')])
    assert.equal(embedImage(bad,'Test123'),null);
  await assert.rejects(publicPreview('Test123',async()=>new Response('',{status:429})),e=>e.safetyStop);
  assert.equal(decision({state:'review',step:2,since:1,next:2},'unreadable',8*day).since,null);
});
test('a matched Saved tile records progress and avoids unnecessary visits',async t=>{
  const {store,browser}=setup(t);
  browser.collectSaved=async({previews})=>previews.onTile('Test123');
  browser.referenceMetadata=async()=>{throw Error('unexpected visit');};
  const progress=[];
  const r=await verifyPosts({store,browser,advanced:true,thumbnailRoot:'unused-fixture-directory',onProgress:p=>progress.push(p)});
  assert.equal(r.counts.available,1);
  assert.equal(progress.at(-1).done,1);
  assert.equal(progress.at(-1).covers,1);
});
test('Stop during the public lookup delay preserves prior state',async t=>{
  const {store,run}=setup(t);
  const before=store.checkStamp('Test123');
  let active=true;
  const r=await run(0,{active:()=>active,wait:async()=>{active=false;}});
  assert.ok(r.stopped);
  assert.deepEqual(r.pending,['Test123']);
  assert.deepEqual(store.checkStamp('Test123'),before);
});
