import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,readdir} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {repairGrid} from '../src/grid-previews.mjs';
import {saveThumbnail,readThumbnail,thumbnailName} from '../src/thumbnails.mjs';

// No network. Simulate a grid which changes order while the covers are being read.
const url=id=>'https://www.instagram.com/p/'+id+'/';
const image=n=>Buffer.from([255,216,n,255,217]);
async function setup(t){
  const thumbnailRoot=await mkdtemp(join(tmpdir(),'grid-test-'));
  t.after(()=>rm(thumbnailRoot,{recursive:true,force:true}));
  return {thumbnailRoot,active:()=>true,blocked:()=>false,wait:async()=>{},pages:1,
    store:{list:()=>['AAA','BBB','CCC'].map(id=>({id}))}};
}
test('matches grid covers by post and preserves existing and newly repaired files',async t=>{
  const args=await setup(t),root=args.thumbnailRoot;
  await saveThumbnail(root,'AAA',image(1));
  const result=await repairGrid({...args,evalPage:async expression=>{
    if(expression.includes('location.pathname'))return {path:'/user/saved/all-posts/',links:['AAA','BBB','CCC','DDD'].map(url)};
    await saveThumbnail(root,'BBB',image(2));
    return ['DDD','CCC','BBB','AAA'].map(id=>({href:url(id),data:image(3).toString('base64')}));
  }});
  assert.equal(result.remaining,0);
  for(const [i,id] of ['AAA','BBB','CCC'].entries())assert.deepEqual(await readThumbnail(root,thumbnailName(id)),image(i+1));
  assert.equal((await readdir(root)).length,3);
});
test('an access warning stops the scan before a cover is saved',async t=>{
  const args=await setup(t);
  await assert.rejects(repairGrid({...args,evalPage:async()=>({path:'/accounts/login/',password:true})}),{safetyStop:true});
  assert.deepEqual(await readdir(args.thumbnailRoot),[]);
});

// Only use the named creator on the exact post URL. Leave real titles and saved analysis alone.
test('named grid links improve generic titles only',async t=>{
  const args=await setup(t);
  const posts=[{id:'AAA',title:'Instagram post'},{id:'BBB',title:'Real caption'},{id:'CCC',title:'Instagram video',result:{summary:'Done'}}];
  const changed=[];
  args.store={list:()=>posts,get:id=>posts.find(v=>v.id===id),updateVideoMetadata:(id,fields)=>changed.push([id,fields.title])};
  await repairGrid({...args,evalPage:async expression=>expression.includes('location.pathname')?
    {path:'/user/saved/all-posts/',links:posts.map(v=>'https://www.instagram.com/some.creator/reel/'+v.id+'/')}:[]});
  assert.deepEqual(changed,[['AAA','Instagram post from @some.creator']]);
});
