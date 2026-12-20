import test from 'node:test';import assert from 'node:assert/strict';
import {switchKey,postJson} from '../public/sync-controls.mjs';
// Owner, 20 Dec 2026: while a sync ran, ticks the owner had just made kept clearing. The switches are redrawn only when the saved switch values
// change, never because the list of posts changed.
test('switches redraw only when their saved values change',()=>{const a=switchKey({enabled:true,backfill:false,items:[{code:'A'}],running:true});assert.equal(a,switchKey({enabled:true,backfill:false,items:[{code:'A'},{code:'B'}],running:false}));assert.notEqual(a,switchKey({enabled:false,backfill:false}));assert.notEqual(a,switchKey({enabled:true,backfill:true}));});
// Sync now used the shared save lock for the whole sync, so "Save auto-sync settings" was refused ("Another change is saving") until it ended.
// A long request goes through postJson, which takes no lock, so a save made meanwhile goes through.
test('a long request does not hold the save lock',async()=>{let release;const calls=[];const fetchImpl=(path,init)=>{calls.push([path,JSON.parse(init.body),init.headers['x-research-token']]);return path==='/long'?new Promise(r=>{release=()=>r({ok:true,json:async()=>({message:'done'})});}):Promise.resolve({ok:true,json:async()=>({saved:true})});};
 const long=postJson('/long',{},{token:'t',fetchImpl});const save=await postJson('/save',{a:1},{token:'t',fetchImpl});assert.deepEqual(save,{saved:true});release();assert.deepEqual(await long,{message:'done'});assert.deepEqual(calls,[['/long',{},'t'],['/save',{a:1},'t']]);
 await assert.rejects(postJson('/bad',{},{token:'t',fetchImpl:async()=>({ok:false,json:async()=>({error:'Nope'})})}),/Nope/);});
