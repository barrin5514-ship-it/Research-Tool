// The tool must be able to tell a black frame from a normal one (owner, 25 Dec 2026). Made-up clips only; nothing is downloaded.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {processVideo} from '../src/processor.mjs';

async function run(t,color){
  const root=await mkdtemp(join(resolve('.'),'.processor-test-'));t.after(()=>rm(root,{recursive:true,force:true}));
  const clip=join(root,'clip.mp4');
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=c='+color+':s=160x120:d=2:r=5','-pix_fmt','yuv420p','-y',clip],{windowsHide:true});
  const bytes=await readFile(clip);
  return processVideo({id:'sample'+color,url:'https://www.instagram.com/reel/SAMPLE1/',title:'Sample'},{
    scratchRoot:join(root,'scratch'),thumbnailRoot:join(root,'thumbs'),
    fetcher:async(url,options)=>options.method==='POST'?Response.json({status:'tunnel',url:'http://127.0.0.1:9100/tunnel?id=x'}):new Response(bytes,{headers:{'content-type':'video/mp4'}}),
  });
}
test('a bright frame becomes the preview picture',async t=>{assert.ok((await run(t,'white')).result.thumbnail);});
test('a black frame does not become the preview picture',async t=>{assert.equal((await run(t,'black')).result.thumbnail,undefined);});
