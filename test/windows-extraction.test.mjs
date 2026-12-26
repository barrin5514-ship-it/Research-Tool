import test from 'node:test';
import assert from 'node:assert/strict';
import {createWindowsExtraction} from '../src/windows-extraction.mjs';
test('Windows extraction passes local inputs as separate arguments and retains text only',async()=>{
 const calls=[];const extract=createWindowsExtraction({run:async(binary,args)=>{calls.push(args);return {stdout:JSON.stringify(args.includes('speech')?{text:'known speech'}:{items:[{text:'KNOWN OCR'}]})};}});
 const result=await extract({audioPath:'C:/scratch/audio.wav',frames:[{path:'C:/scratch/frame.jpg',timeSeconds:1}]});
 assert.equal(result.transcript,'known speech');assert.equal(result.ocr[0].text,'KNOWN OCR');assert.equal(calls.length,2);assert.ok(calls.every(x=>x.includes('-NoProfile')));
 // Without this, a computer that refuses script files reads no on-screen text at all (found 25 Dec 2026).
 assert.ok(calls.every(x=>x[x.indexOf('-ExecutionPolicy')+1]==='RemoteSigned'));
});
test('missing native capabilities produce explicit partial output',async()=>{
 const result=await createWindowsExtraction({run:async()=>{throw Error('missing');}})({audioPath:'a',frames:[{path:'b'}]});
 assert.equal(result.transcript,null);assert.equal(result.warnings.length,2);
});

test('one OCR program reads every frame, and an unreadable frame does not discard the others',async()=>{
 const calls=[];
 const extract=createWindowsExtraction({run:async(binary,args)=>{calls.push(args);return {stdout:'{"items":[{"text":"","failed":true},{"text":"LATER FRAME TEXT","failed":false}]}'};}});
 const result=await extract({frames:[{path:'first.jpg',timeSeconds:1},{path:'second.jpg',timeSeconds:2}]});
 assert.equal(calls.length,1);assert.deepEqual(calls[0].slice(-2),['first.jpg','second.jpg']);
 assert.deepEqual(result.ocr,[{text:'LATER FRAME TEXT',timeSeconds:2}]);assert.equal(result.warnings.length,1);
});
test('OCR and Whisper run at the same time, and each reports its own time',async()=>{
 let speaking,ocrStarted=false;
 const extract=createWindowsExtraction({whisper:()=>new Promise(resolve=>{speaking=resolve;}),run:async()=>{ocrStarted=true;speaking('spoken words');return {stdout:'{"items":[{"text":"ON SCREEN"}]}'};}});
 const result=await extract({audioPath:'a.wav',frames:[{path:'a.jpg',timeSeconds:0}]});
 assert.equal(ocrStarted,true);assert.equal(result.transcript,'spoken words');assert.equal(result.ocr[0].text,'ON SCREEN');
 assert.deepEqual(Object.keys(result.timings).sort(),['ocr','whisper']);
});
