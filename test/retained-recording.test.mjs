// 25 Dec 2026: a screen recording kept from an earlier failed attempt has no length in its header. A fresh recording is
// repaired before it is read, but a reused one was not, so "Try again" failed with INVALID_MEDIA for ever.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, open, rm } from 'node:fs/promises';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { processVideo } from '../src/processor.mjs';

test('a reused screen recording without a length is repaired and read', async (t) => {
  const root = await mkdtemp(path.join(path.resolve('.'), '.retained-recording-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const kept = path.join(root, 'retained-media', 'kept-recording');
  await mkdir(kept, { recursive: true });
  // Live WebM leaves out the length, exactly as a browser recording does.
  const file = await open(path.join(kept, 'input.mp4'), 'w');
  await new Promise((done, failed) => {
    const maker = spawn('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=64x64:r=5', '-t', '1', '-c:v', 'libvpx', '-f', 'webm', '-live', '1', 'pipe:1'], { stdio: ['ignore', file.fd, 'ignore'] });
    maker.on('error', failed);
    maker.on('close', code => code ? failed(Error('ffmpeg ' + code)) : done());
  });
  await file.close();
  const result = await processVideo({ id: 'kept-recording', url: 'https://www.instagram.com/reel/KEPT1/', title: 'Kept' }, {
    scratchRoot: path.join(root, 'scratch'),
    thumbnailRoot: path.join(root, 'thumbs'),
    fetcher: async () => { throw Error('no download expected'); },
    analyze: async () => { throw Error('provider down'); },
  });
  assert.equal(result.result.extraction.mode, 'retained');
  assert.ok(result.result.extraction.durationSeconds > 0.5);
});
