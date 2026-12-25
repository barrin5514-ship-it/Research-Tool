// Owner request, 25 Dec 2026: use Gemini 3.8 when it answers, and 3.6 only when 3.8 is overloaded.
import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,rm,writeFile,readFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createVideoWatcher,geminiModels,GeminiLimitError} from '../src/gemini-video.mjs';
import {LibraryStore} from '../src/store.mjs';

const NOTES={summary:'A pivot drill',onScreen:[],onScreenText:[],speech:'',topic:'boxing',takeaways:[],tools:[],people:[],products:[],unclear:[],confidence:'high'};
const problem=(status,message='x')=>Object.assign(Error(message),{status});
const busy=()=>problem(503,'This model is currently experiencing high demand.');
async function setup(t,answer,models=geminiModels({})){
  const dir=await mkdtemp(join(tmpdir(),'gemini-fallback-')),store=new LibraryStore(':memory:');
  t.after(async()=>{store.close();await rm(dir,{recursive:true,force:true});});
  const asked=[],calls=[],lines=[],waits=[];
  const client={files:{upload:async()=>{calls.push('upload');return {name:'files/a',uri:'u',state:'ACTIVE'};},get:async()=>({state:'ACTIVE'}),delete:async()=>{calls.push('delete');}},
    interactions:{create:async body=>{asked.push(body.model);const a=answer(body.model,asked.length);if(a instanceof Error)throw a;return {output_text:JSON.stringify(a)};}}};
  const watch=createVideoWatcher({apiKey:'fixture',store,client,...models,pollMs:1,wait:async ms=>{waits.push(ms);},log:x=>lines.push(x)});
  let n=0;const see=async()=>{const file=join(dir,++n+'.mp4');await writeFile(file,'video '+n);return watch({job:{id:'post'+n},inputPath:file});};
  return {store,asked,calls,lines,waits,see};
}

test('3.8 is used when it answers, and 3.6 is never asked',async t=>{
  const x=await setup(t,()=>NOTES),out=await x.see();
  assert.deepEqual(x.asked,['gemini-3.8-flash']);assert.equal(out.notes.model,'gemini-3.8-flash');
});

test('an overloaded 3.8 hands the same upload to 3.6 at once, and the notes say which model wrote them',async t=>{
  const x=await setup(t,model=>model==='gemini-3.8-flash'?busy():NOTES),out=await x.see();
  assert.deepEqual(x.asked,['gemini-3.8-flash','gemini-3.6-flash']);assert.deepEqual(x.calls,['upload','delete']);assert.deepEqual(x.waits,[]);
  assert.equal(out.notes.model,'gemini-3.6-flash');assert.equal(x.store.videoNotes('post1').model,'gemini-3.6-flash');
  assert.match(x.lines.join(),/gemini-3\.8-flash.*gemini-3\.6-flash/);
});

test('every new video tries 3.8 first again, so it goes back by itself',async t=>{
  let down=true;const x=await setup(t,model=>down&&model==='gemini-3.8-flash'?busy():NOTES);
  await x.see();down=false;const second=await x.see();
  assert.equal(second.notes.model,'gemini-3.8-flash');assert.deepEqual(x.asked,['gemini-3.8-flash','gemini-3.6-flash','gemini-3.8-flash']);
});

test('when both are overloaded it waits and tries again, then uses the older method',async t=>{
  const x=await setup(t,()=>busy()),out=await x.see();
  assert.match(out.warning,/older method/);assert.equal(x.asked.length,8);assert.equal(x.waits.length,3);
});

test('a used-up daily limit still stops cleanly, and a bad key or refused video does not go to 3.6',async t=>{
  const limit=await setup(t,()=>problem(429,'Quota exceeded per day'));
  await assert.rejects(limit.see(),GeminiLimitError);assert.deepEqual(limit.asked,['gemini-3.8-flash']);
  for(const status of [400,401,404]){const x=await setup(t,()=>problem(status));assert.ok((await x.see()).warning);assert.deepEqual(x.asked,['gemini-3.8-flash']);}
});

test('both models can be set in .env, the second can be switched off, and one command can override',async t=>{
  assert.deepEqual(geminiModels({}),{model:'gemini-3.8-flash',fallbackModel:'gemini-3.6-flash'});
  assert.deepEqual(geminiModels({GEMINI_MODEL:' a ',GEMINI_FALLBACK_MODEL:'b'}),{model:'a',fallbackModel:'b'});
  assert.equal(geminiModels({GEMINI_FALLBACK_MODEL:'off'}).fallbackModel,'');
  assert.equal(geminiModels({GEMINI_MODEL:'gemini-3.6-flash'}).fallbackModel,'');
  assert.equal(geminiModels({GEMINI_MODEL:'a'},{GEMINI_MODEL:'c'}).model,'c');
  const off=await setup(t,()=>busy(),geminiModels({GEMINI_FALLBACK_MODEL:'off'}));await off.see();assert.ok(off.asked.every(m=>m==='gemini-3.8-flash'));
  assert.match(await readFile(new URL('../.env.example',import.meta.url),'utf8'),/^GEMINI_FALLBACK_MODEL=gemini-3\.6-flash\r?$/m);
});
