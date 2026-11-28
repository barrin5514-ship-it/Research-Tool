// These tests build the Personafy hand-off exactly the way the real server builds it
// (through createApp), then use the dashboard's own web requests. Only the outside
// world is faked: the hand-off folder is temporary, Instagram is a stand-in, and
// Cobalt is "not running". The real download engine and real file checks are used.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, unlink, readdir, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, basename } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { setTimeout as delay } from 'node:timers/promises';
import { LibraryStore } from '../src/store.mjs';
import { ResearchQueue } from '../src/queue.mjs';
import { createApp } from '../src/server.mjs';
import { acquireReference } from '../src/reference-acquisition.mjs';
import { fileHash } from '../src/reference-media.mjs';
import { cdn } from './fixtures/instagram-post.mjs';

const run = promisify(execFile);
const postUrl = code => 'https://www.instagram.com/p/' + code + '/';

// Starts a real dashboard server whose hand-off writes into a temporary folder.
async function dashboard(t, { images = 1, expected = images, video = false, beforeImages = async () => {} } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'research-prod-handoff-'));
  const root = join(base, 'handoff');
  // Make a tiny real picture and a tiny real video so the file checks have true media to open.
  const png = join(base, 'fixture.png');
  const mp4 = join(base, 'fixture.mp4');
  await run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=32x32', '-frames:v', '1', '-threads', '1', '-y', png], { windowsHide: true, timeout: 15000 });
  if (video) await run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=blue:s=64x64:r=5', '-t', '1', '-c:v', 'libx264', '-pix_fmt', 'yuv420p', '-threads', '1', '-y', mp4], { windowsHide: true, timeout: 15000 });
  const picture = await readFile(png);
  const clip = video ? await readFile(mp4) : null;
  // Instagram's own item list: "expected" items. Only the first "images" can be downloaded.
  const items = Array.from({ length: video ? 1 : expected }, (_, index) => ({
    position: index + 1, kind: video ? 'video' : 'image', url: cdn(`item-${index + 1}`), hasAudio: false,
  }));
  const publicFetcher = async address => {
    await beforeImages();
    const position = items.findIndex(item => item.url === address) + 1;
    const bytes = video ? clip : position && position <= images ? picture : null;
    return bytes ? { status: 200, headers: {}, bytes } : { status: 404, headers: {}, bytes: Buffer.alloc(0) };
  };
  const browserSession = {
    status: async () => ({ available: true, ownerConfirmed: true, windowOpen: false }),
    referenceMetadata: async () => ({ caption: 'Real caption', postedAt: '2026-11-20T12:00:00Z', itemList: { itemCount: items.length, items }, hasVideo: video, imageUrls: [] }),
    captureReference: async () => { throw Error('A full browser recording was unavailable.'); },
  };
  const store = new LibraryStore(':memory:');
  const queue = new ResearchQueue(store, async () => ({ status: 'needs_analysis', result: {} }));
  const server = createApp({
    store, queue, browserSession, thumbnailRoot: join(base, 'thumbnails'),
    handoffOptions: {
      root,
      audit: async () => ({ database: 'fixture', mediaRoot: 'fixture', posts: [], checkedAt: '2026-11-27T00:00:00Z' }),
      wait: async () => {},
      // The real download engine, with a pretend media server and Cobalt switched off,
      // so no network is touched.
      acquire: (job, options) => acquireReference(job, { ...options, publicFetcher, fetcher: async () => { throw Error('Cobalt is not running'); } }),
    },
  });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const address = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    await server.maintenanceClose();
    await queue.stop();
    await new Promise(done => server.close(done));
    store.close();
    assert.ok(resolve(base).startsWith(resolve(tmpdir())) && basename(base).startsWith('research-prod-handoff-'));
    await rm(base, { recursive: true, force: true });
  });
  // "refresh" is what the dashboard does every few seconds.
  const refresh = async () => (await (await fetch(address + '/api/state')).json());
  // Presses a dashboard button, with the same safety token the real page uses.
  const press = async (path, body = {}) => {
    const { csrf } = await refresh();
    return fetch(address + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: address, 'x-research-token': csrf }, body: JSON.stringify(body) });
  };
  const send = async code => {
    store.import([{ shortcode: code, url: postUrl(code), title: 'Picked post', collections: [] }]);
    const response = await press('/api/reference-handoff/send', { ids: [code] });
    assert.equal(response.status, 200);
    await finished(code);
  };
  // Wait for the background send to write its final answer to the master list.
  // This reads the file only, so it does not trigger a dashboard refresh.
  const finished = async code => {
    for (let attempt = 0; attempt < 200; attempt++) {
      try {
        const master = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'));
        const entry = master.posts.find(p => p.postCode === code);
        const row = JSON.parse(store.db.prepare('SELECT record_json FROM reference_handoffs WHERE code=?').get(code).record_json);
        if (entry && row.attempts > 0 && row.reason !== 'The hand-off is being prepared.') { await delay(100); return; }
      } catch {}
      await delay(50);
    }
    assert.fail('The send did not finish.');
  };
  const masterEntry = async code => JSON.parse(await readFile(join(root, 'index.json'), 'utf8')).posts.find(p => p.postCode === code);
  const item = async code => (await refresh()).referenceHandoff.items.find(i => i.code === code);
  return { root, send, press, refresh, item, masterEntry, store };
}

test('production wiring: a sent photo has real media files and stays Done after dashboard refreshes', async t => {
  const x = await dashboard(t);
  await x.send('Photo1');
  assert.equal((await x.masterEntry('Photo1')).status, 'Done', 'the send itself reports Done');
  const first = await x.item('Photo1');
  assert.equal(first.status, 'Done', 'first refresh must not flip Done to Incomplete');
  assert.equal((await x.item('Photo1')).status, 'Done', 'second refresh must also stay Done');
  assert.equal((await x.masterEntry('Photo1')).status, 'Done');
  assert.equal(first.files.length, 1);
  const saved = join(x.root, 'Photo1', first.files[0].name);
  assert.ok((await stat(saved)).size > 0, 'an actual media file is inside the post folder');
  assert.equal(await fileHash(saved), first.files[0].sha256);
});

test('production wiring: a full carousel and a full video stay Done', async t => {
  const carousel = await dashboard(t, { images: 2 });
  await carousel.send('Carousel1');
  assert.equal((await carousel.item('Carousel1')).status, 'Done');
  assert.deepEqual((await readdir(join(carousel.root, 'Carousel1'))).sort(), ['index.json', 'media-01.png', 'media-02.png']);
  const film = await dashboard(t, { video: true });
  await film.send('Video1');
  const entry = await film.item('Video1');
  assert.equal(entry.status, 'Done');
  assert.equal(entry.files[0].kind, 'video');
  assert.equal((await film.item('Video1')).status, 'Done');
});

test('production wiring: a deleted media file turns the record Incomplete on refresh', async t => {
  const x = await dashboard(t);
  await x.send('Gone1');
  const done = await x.item('Gone1');
  assert.equal(done.status, 'Done');
  await unlink(join(x.root, 'Gone1', done.files[0].name));
  assert.equal((await x.item('Gone1')).status, 'Incomplete');
  assert.equal((await x.masterEntry('Gone1')).status, 'Incomplete');
});

test('production wiring: a corrupted media file turns the record Incomplete, even at the same size', async t => {
  const x = await dashboard(t);
  await x.send('Broken1');
  const done = await x.item('Broken1');
  assert.equal(done.status, 'Done');
  // Overwrite the picture with the same number of junk bytes. The pause makes sure
  // Windows records a new "last changed" time.
  await delay(50);
  await writeFile(join(x.root, 'Broken1', done.files[0].name), Buffer.alloc(done.files[0].bytes, 7));
  assert.equal((await x.item('Broken1')).status, 'Incomplete');
});

test('production wiring: Stop halts a hand-picked send, and the next send still works', async t => {
  // The "gate" holds the first picture download open so Stop can be pressed mid-send.
  let release;
  const gate = new Promise(done => { release = done; });
  let reached;
  const downloading = new Promise(done => { reached = done; });
  let calls = 0;
  const x = await dashboard(t, { beforeImages: async () => { calls += 1; if (calls === 1) { reached(); await gate; } } });
  const sending = x.send('Stopped1');
  await downloading;
  const stopped = await x.press('/api/stop');
  assert.equal(stopped.status, 200);
  release();
  await sending;
  assert.notEqual((await x.item('Stopped1')).status, 'Done', 'a stopped send must not report Done');
  await x.send('After1');
  assert.equal((await x.item('After1')).status, 'Done', 'an earlier Stop must not block new sends');
});

test('production wiring: a carousel with a missing slide never reports Done', async t => {
  const x = await dashboard(t, { images: 1, expected: 3 });
  await x.send('Partial1');
  assert.equal((await x.item('Partial1')).status, 'Incomplete');
});
