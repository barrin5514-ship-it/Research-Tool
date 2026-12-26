// 26 Dec 2026: a "•" or "é" in a picture made the whole text reading fail for that post.
import test from 'node:test';
import assert from 'node:assert/strict';
import {execFileSync} from 'node:child_process';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {createWindowsExtraction} from '../src/windows-extraction.mjs';
test('bullets and accented letters in a picture are read correctly',{skip:process.platform!=='win32'},async t=>{
  const dir=await mkdtemp(join(resolve('.'),'.processor-test-'));t.after(()=>rm(dir,{recursive:true,force:true}));
  await writeFile(join(dir,'t.txt'),'• Café menu • Crème brûlée','utf8');
  execFileSync('ffmpeg',['-nostdin','-v','error','-f','lavfi','-i','color=white:s=1000x200','-vf',"drawtext=fontfile='C\\:/Windows/Fonts/arial.ttf':textfile=t.txt:fontsize=56:x=40:y=70:fontcolor=black",'-frames:v','1','-y','t.jpg'],{cwd:dir,windowsHide:true});
  const out=await createWindowsExtraction()({frames:[{path:join(dir,'t.jpg'),timeSeconds:0}]});
  assert.deepEqual(out.warnings,[]);assert.match(out.ocr[0].text,/Café/);
});
