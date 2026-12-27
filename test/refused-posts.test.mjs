// 25 Dec 2026: seven posts could not be sent to Personafy. Three real causes: phone pictures with an extra HDR layer were
// refused, a slideshow holding one picture was refused, and a removed post gave a misleading reason (and a wrong caption).
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { validateMedia } from '../src/reference-media.mjs';
import { postItemList } from '../src/instagram-post-data.mjs';
import { readSavedPage } from '../src/saved-page.mjs';
import { enrichPosts } from '../src/post-enrichment.mjs';
import { acquireReference } from '../src/reference-acquisition.mjs';
import { createBrowserFallback } from '../src/browser-fallback.mjs';
import { LibraryStore } from '../src/store.mjs';
import { failedReason } from '../public/result-view.mjs';
import { photo, carousel, pageBlock } from './fixtures/instagram-post.mjs';

const run = promisify(execFile);
const GONE = Object.assign(Error('This post is no longer on Instagram.'), { code: 'POST_UNAVAILABLE' });

async function pictures(t) {
  const root = await mkdtemp(join(tmpdir(), 'refused-posts-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const plain = join(root, 'plain.jpg');
  await run('ffmpeg', ['-nostdin', '-v', 'error', '-f', 'lavfi', '-i', 'testsrc=s=200x200', '-frames:v', '1', '-y', plain]);
  return { root, plain, bytes: await readFile(plain) };
}

// Adds the note a phone writes to say "a second (HDR) picture follows". Instagram keeps the note but drops that picture.
function withHdrNote(jpeg) {
  const body = Buffer.alloc(4 + 8 + 2 + 36 + 4 + 32);
  body.write('MPF\0', 0, 'latin1');
  body.write('II*\0', 4, 'latin1'); body.writeUInt32LE(8, 8);
  body.writeUInt16LE(3, 12);
  const tag = (at, id, type, count, value) => { body.writeUInt16LE(id, at); body.writeUInt16LE(type, at + 2); body.writeUInt32LE(count, at + 4); typeof value === 'string' ? body.write(value, at + 8, 'latin1') : body.writeUInt32LE(value, at + 8); };
  tag(14, 0xb000, 7, 4, '0100'); tag(26, 0xb001, 4, 1, 2); tag(38, 0xb002, 7, 32, 50);
  body.writeUInt32LE(0x030000, 54); body.writeUInt32LE(jpeg.length, 58);
  body.writeUInt32LE(2000, 74); body.writeUInt32LE(3000, 78);
  const head = Buffer.from([0xff, 0xe2, 0, 0]); head.writeUInt16BE(body.length + 2, 2);
  return Buffer.concat([jpeg.subarray(0, 2), head, body, jpeg.subarray(2)]);
}

test('a phone picture whose HDR layer was dropped is still a good picture', async t => {
  const { root, bytes } = await pictures(t);
  const file = join(root, 'phone.jpg');
  await writeFile(file, withHdrNote(bytes));
  const { stdout } = await run('ffprobe', ['-v', 'quiet', '-show_entries', 'format=format_name', '-of', 'csv=p=0', file]);
  assert.match(stdout, /jpeg_mpf/, 'the test picture must be the kind that failed');
  const checked = await validateMedia(file);
  assert.deepEqual([checked.kind, checked.extension, checked.width, checked.height], ['image', 'jpg', 200, 200]);
});

test('a half-downloaded picture is refused', async t => {
  const { root, bytes } = await pictures(t);
  const file = join(root, 'half.jpg');
  await writeFile(file, bytes.subarray(0, Math.floor(bytes.length / 2)));
  await assert.rejects(validateMedia(file));
});

test('a slideshow holding a single picture is accepted', () => {
  const list = postItemList([pageBlock(carousel('One01', [photo('a')]))], 'One01');
  assert.equal(list?.itemCount, 1);
  assert.equal(list.items[0].kind, 'image');
});

test('a removed post is named as removed, not read from the profile page shown instead', async () => {
  const cdp = {
    on: () => () => {},
    send: async (method, params = {}) => {
      if (method === 'Target.createTarget') return { targetId: 'target' };
      if (method === 'Target.attachToTarget') return { sessionId: 'own' };
      if (method !== 'Runtime.evaluate') return {};
      return { result: { value: vm.runInNewContext(params.expression, {
        location: { origin: 'https://www.instagram.com', pathname: '/someone/' }, URL,
        document: { title: 'Someone', body: { innerText: "Sorry, this page isn't available." }, querySelector: () => null, querySelectorAll: () => [] },
      }) } };
    },
  };
  await assert.rejects(readSavedPage({ browserPath: 'installed', profile: 'p', postUrl: 'https://www.instagram.com/p/Gone01/', wait: async () => {}, startBrowser: async () => ({ cdp, stop: async () => {} }) }), { code: 'POST_UNAVAILABLE' });
});

test('the hand-off and the batch both say the post was removed', async t => {
  await assert.rejects(acquireReference({ url: 'https://www.instagram.com/p/Gone01/' }, { directory: '.', browser: { referenceMetadata: async () => { throw GONE; } } }), /no longer on Instagram/);
  const root = await mkdtemp(resolve('.processor-test-gone-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  let anonymous = 0;
  const controller = await createBrowserFallback({ dataRoot: join(root, 'profiles'), browserPath: 'stand-in', profileProcesses: async () => ({ all: [] }), ytDlp: null, wait: async () => {}, readPost: async () => { throw GONE; }, capture: { async capture() { anonymous++; throw Error('none'); } } });
  await controller.confirm();
  await assert.rejects(controller.acquire({ job: { url: 'https://www.instagram.com/p/Gone01/' }, attemptPath: root, inputPath: join(root, 'input.mp4') }), { code: 'POST_UNAVAILABLE' });
  assert.equal(anonymous, 0);
  assert.match(failedReason({ status: 'failed', error: 'POST_UNAVAILABLE' }), /removed/);
});

test('one removed post does not stop the captions of the others, and gets no made-up caption', async t => {
  const { root, bytes } = await pictures(t);
  const store = new LibraryStore(':memory:');
  t.after(() => store.close());
  for (const code of ['Gone01', 'Here01']) store.import([{ shortcode: code, url: 'https://www.instagram.com/p/' + code + '/', title: 'Instagram post', collections: [] }]);
  const result = await enrichPosts({ store, thumbnailRoot: join(root, 'thumbs'), ids: ['Gone01', 'Here01'], delayMs: 0, wait: async () => {},
    browser: { postPreview: async url => { if (url.includes('Gone01')) throw GONE; return { caption: 'Hello', thumbnailBase64: bytes.toString('base64') }; } } });
  assert.equal(result.done, 1);
  assert.equal(result.stopped, null);
  // One failed lookup is only a reason to check again.
  assert.match(result.message, /Links to verify: 1/);
  assert.equal(store.postChecks()[0].state,'review');
  assert.equal(store.get('Gone01').title, 'Instagram post');
  assert.equal(store.get('Here01').title, 'Hello');
});

test('the item list is read even when the page adds it a few seconds late', async () => {
  let looks = 0;
  const cdp = {
    on: () => () => {},
    send: async (method, params = {}) => {
      if (method === 'Target.createTarget') return { targetId: 'target' };
      if (method === 'Target.attachToTarget') return { sessionId: 'own' };
      if (method !== 'Runtime.evaluate') return {};
      return { result: { value: vm.runInNewContext(params.expression, {
        location: { origin: 'https://www.instagram.com', pathname: '/p/Late01/' }, URL,
        document: { title: 'Post', body: { innerText: 'A normal post' }, querySelector: () => null,
          querySelectorAll: selector => selector.includes('application/json') && ++looks > 2 ? [{ textContent: pageBlock(carousel('Late01', [photo('a'), photo('b')])) }] : [] },
      }) } };
    },
  };
  const waits = [];
  const read = () => readSavedPage({ browserPath: 'installed', profile: 'p', postUrl: 'https://www.instagram.com/p/Late01/', wait: async ms => { waits.push(ms); }, startBrowser: async () => ({ cdp, stop: async () => {} }) });
  assert.equal((await read()).itemList?.itemCount, 2);
  // A page that never gives the list is still given up on, after a short while.
  looks = -1000; waits.length = 0;
  assert.equal((await read()).itemList, null);
  assert.ok(waits.reduce((sum, ms) => sum + ms, 0) <= 20000);
});

test('a reel link is read from its ordinary post page, because the reels viewer has no item list', async () => {
  let opened = '';
  const cdp = {
    on: () => () => {},
    send: async (method, params = {}) => {
      if (method === 'Target.createTarget') return { targetId: 'target' };
      if (method === 'Target.attachToTarget') return { sessionId: 'own' };
      if (method === 'Page.navigate') opened = new URL(params.url).pathname;
      if (method !== 'Runtime.evaluate') return {};
      return { result: { value: vm.runInNewContext(params.expression, {
        location: { origin: 'https://www.instagram.com', pathname: opened }, URL,
        document: { title: 'Post', body: { innerText: 'A normal post' }, querySelector: () => null,
          querySelectorAll: selector => selector.includes('application/json') && opened.startsWith('/p/') ? [{ textContent: pageBlock(carousel('Reel01', [photo('a'), photo('b')])) }] : [] },
      }) } };
    },
  };
  for (const kind of ['reel', 'reels', 'p']) {
    const meta = await readSavedPage({ browserPath: 'installed', profile: 'p', postUrl: 'https://www.instagram.com/' + kind + '/Reel01/', wait: async () => {}, startBrowser: async () => ({ cdp, stop: async () => {} }) });
    assert.equal(opened, '/p/Reel01/');
    assert.equal(meta.itemList?.itemCount, 2, kind);
  }
});
