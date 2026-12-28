import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {LibraryStore} from '../src/store.mjs';
import {releaseCopies} from '../src/personafy-cleanup.mjs';
import {fileHash} from '../src/reference-media.mjs';
import {ReferenceHandoff} from '../src/reference-handoff.mjs';
import {progressRows} from '../public/progress.mjs';

// Use temporary, separate libraries. Never access real handoff files from a test.
test('only independent, playable, complete, identical copies allow cleanup',async t=>{
 const base=await mkdtemp(join(tmpdir(),'copy-test-')),retained=join(base,'local'),mediaRoot=join(base,'external');
 const store=new LibraryStore(':memory:');
 t.after(async()=>{store.close();await rm(base,{recursive:true,force:true});});
 const handoff=new ReferenceHandoff({store,root:join(base,'handoff')});
 const code='Copy123',post={shortcode:code,title:'Fixture post',url:'https://www.instagram.com/p/Copy123/',collections:[]};
 store.import([post]);
 await mkdir(mediaRoot);await mkdir(join(retained,code),{recursive:true});
 const file=join(retained,code,'input.mp4'),extra=join(retained,code,'slide-2.jpg'),other=join(mediaRoot,'copy.mp4');
 await writeFile(file,'abc');await writeFile(other,'xyz');await writeFile(extra,'different');
 const record={code,status:'Done',files:[{sha256:await fileHash(file),bytes:3}]};
 store.db.prepare('INSERT INTO reference_handoffs VALUES(?,?)').run(code,JSON.stringify(record));
 assert.match((await handoff.sendSelected([code])).message,/No new transfer/);
 assert.equal(handoff.running,false);
 const audit=async()=>({mediaRoot,posts:[{code,good:true,files:['copy.mp4']}]});
 const run=options=>releaseCopies({store,retained,audit,validate:async()=>true,...options});
 assert.equal((await run()).verified,0);
 await writeFile(other,'abc');
 assert.equal((await run({validate:async()=>{throw Error('broken');}})).verified,0);
 assert.equal((await run({audit:async()=>({mediaRoot:retained,posts:[{code,good:true,files:[code+'/input.mp4']}]})})).verified,0);
 assert.equal(await readFile(file,'utf8'),'abc');
 assert.equal((await run()).bytes,3);
 await assert.rejects(readFile(file),{code:'ENOENT'});
 assert.equal(await readFile(other,'utf8'),'abc');
 assert.equal(await readFile(extra,'utf8'),'different');
 store.import([post]);
 assert.equal(store.list().length,0);
 assert.equal(store.get(code),undefined);
 assert.equal(store.claim(),undefined);
 assert.equal((await run()).files,0);
});

// Unknown totals show activity, with no invented completion percentage.
test('global progress uses real counts and separates open-ended activity',()=>{
 const rows=progressRows({cleanup:{running:true,total:10,done:2},applying:{running:true},enrichment:{running:true,total:4,done:3}});
 assert.equal(rows.find(x=>x.id==='cleanup').percent,20);
 assert.equal(rows.find(x=>x.id==='enrichment').percent,75);
 assert.equal(rows.find(x=>x.id==='applying').percent,null);
});
