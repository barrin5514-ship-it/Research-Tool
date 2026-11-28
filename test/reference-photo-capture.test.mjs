// What may count as a complete post. A post is accepted only when the saved files match
// the item list Instagram itself gives for that post: same number, same kinds, and
// only that post's own files.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readdir, rm, copyFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve, basename } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { acquireReference } from '../src/reference-acquisition.mjs';
import { ReferenceHandoff } from '../src/reference-handoff.mjs';
import { LibraryStore } from '../src/store.mjs';
import { cdn, JPEG, MP4 } from './fixtures/instagram-post.mjs';

const run = promisify(execFile);
// Instagram's item list, as the post page reader hands it over.
const picture = (position, name = 'pic' + position) => ({ position, kind: 'image', url: cdn(name + '.jpg'), hasAudio: false, durationMs: null });
const film = (position, name = 'film' + position) => ({ position, kind: 'video', url: cdn(name + '.mp4'), hasAudio: false, durationMs: null });
const listOf = (...items) => ({ code: 'Post1', itemCount: items.length, items });
const metaFor = itemList => ({ caption: 'A post', itemList, mediaCount: itemList?.itemCount ?? null, hasVideo: Boolean(itemList?.items.some(item => item.kind === 'video')), imageUrls: [] });

// The outside world: Instagram's media servers, Cobalt, and the tool's browser.
function world({ itemList, files = {}, cobalt = null, recording = null, extra = {} }) {
  const asked = [];
  return {
    asked,
    publicFetcher: async url => {
      asked.push(url);
      const bytes = files[url];
      return bytes ? { status: 200, headers: {}, bytes } : { status: 404, headers: {}, bytes: Buffer.alloc(0) };
    },
    fetcher: async (url, options) => {
      if (options?.method !== 'POST' || !cobalt) throw Error('Cobalt is not running');
      return Response.json({ status: 'picker', picker: cobalt.map(address => ({ url: address })) });
    },
    browser: {
      referenceMetadata: async () => metaFor(itemList),
      // The old picture grabber offered whatever pictures were on the page. It must not be used.
      capturePostImages: async () => ({ mediaCount: 7, images: Array.from({ length: 7 }, () => ({ bytes: JPEG })) }),
      captureReference: async () => { if (!recording) throw Error('A full browser recording was unavailable.'); return recording; },
      ...extra,
    },
  };
}

async function acquire(t, setup) {
  const directory = await mkdtemp(join(tmpdir(), 'reference-capture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const w = world(setup);
  const result = await acquireReference({ url: 'https://www.instagram.com/p/Post1/' }, { directory, ...w });
  return { result, asked: w.asked, directory };
}

test('a carousel is saved from exactly its own files and nothing else', async t => {
  const itemList = listOf(picture(1), film(2), picture(3));
  const files = { [itemList.items[0].url]: JPEG, [itemList.items[1].url]: MP4, [itemList.items[2].url]: JPEG };
  const { result, asked } = await acquire(t, { itemList, files });
  assert.equal(result.complete, true);
  assert.equal(result.expected, 3);
  assert.equal(result.method, 'instagram_post_files');
  assert.deepEqual(result.files.map(file => file.position), [1, 2, 3]);
  assert.deepEqual(result.kinds, { 1: 'image', 2: 'video', 3: 'image' });
  assert.deepEqual(asked, itemList.items.map(item => item.url));
});

test('the number of collected files is never used as the expected total', async t => {
  // Cobalt finds one file, but Instagram says this post has four.
  const itemList = listOf(picture(1), picture(2), picture(3), picture(4));
  const { result } = await acquire(t, { itemList, cobalt: ['https://cdn.example/only-one'], files: { 'https://cdn.example/only-one': JPEG } });
  assert.equal(result.expected, 4);
  assert.equal(result.complete, false);
  assert.equal(result.files.length, 0, 'an answer with the wrong number of items is thrown away');
});

test('without Instagram\'s own item count nothing is accepted', async t => {
  const { result } = await acquire(t, { itemList: null, cobalt: ['https://cdn.example/one'], files: { 'https://cdn.example/one': JPEG } });
  assert.equal(result.complete, false);
  assert.equal(result.expected, null);
  assert.equal(result.files.length, 0);
  assert.match(result.reason, /did not say how many items/i);
});

test('extra pictures from other posts are rejected', async t => {
  // One video post. Cobalt offers seven pictures, like the real failure.
  const itemList = listOf(film(1));
  const addresses = Array.from({ length: 7 }, (_, i) => 'https://cdn.example/other' + i);
  const { result } = await acquire(t, { itemList, cobalt: addresses, files: Object.fromEntries(addresses.map(a => [a, JPEG])) });
  assert.equal(result.complete, false);
  assert.equal(result.files.length, 0);
  assert.match(result.reason, /1 item/);
});

test('a still picture is never accepted in place of a video', async t => {
  const itemList = listOf(film(1));
  // Both Instagram's address and Cobalt hand back a picture.
  const { result, directory } = await acquire(t, { itemList, files: { [itemList.items[0].url]: JPEG, 'https://cdn.example/still': JPEG }, cobalt: ['https://cdn.example/still'], recording: { kind: 'image', bytes: JPEG } });
  assert.equal(result.complete, false);
  assert.equal(result.files.length, 0);
  assert.match(result.reason, /video/i);
  assert.ok((await readdir(directory)).every(name => !result.files.some(file => file.path.endsWith(name))));
});

test('when a video cannot be saved there is no fallback to pictures', async t => {
  const { result } = await acquire(t, { itemList: listOf(film(1)) });
  assert.equal(result.complete, false);
  assert.equal(result.files.length, 0);
  assert.match(result.reason, /video/i);
});

test('a carousel with one item missing keeps only its own files and is not complete', async t => {
  const itemList = listOf(picture(1), picture(2), picture(3));
  const { result } = await acquire(t, { itemList, files: { [itemList.items[0].url]: JPEG, [itemList.items[2].url]: JPEG } });
  assert.equal(result.complete, false);
  assert.equal(result.expected, 3);
  assert.deepEqual(result.files.map(file => file.position), [1, 3]);
  assert.match(result.reason, /2 of 3/);
});

test('Cobalt is accepted only when it matches Instagram\'s count and kinds', async t => {
  const itemList = listOf(picture(1), film(2));
  const files = { 'https://cdn.example/a': JPEG, 'https://cdn.example/b': MP4 };
  const { result } = await acquire(t, { itemList, cobalt: Object.keys(files), files });
  assert.equal(result.complete, true);
  assert.equal(result.method, 'cobalt');
  const swapped = await acquire(t, { itemList, cobalt: Object.keys(files).reverse(), files });
  assert.equal(swapped.result.complete, false);
});

test('a screen recording is accepted only for a one-video post recorded in full', async t => {
  const full = { kind: 'video', partial: false, bytes: MP4, expectedMs: 10_000, durationMs: 10_000 };
  const good = await acquire(t, { itemList: listOf(film(1)), recording: full });
  assert.equal(good.result.complete, true);
  assert.equal(good.result.method, 'signed_in_browser_capture');
  const short = await acquire(t, { itemList: listOf(film(1)), recording: { ...full, durationMs: 4000 } });
  assert.equal(short.result.complete, false);
  // One recording can never stand for a whole carousel.
  const several = await acquire(t, { itemList: listOf(film(1), film(2)), recording: full });
  assert.equal(several.result.complete, false);
  assert.equal(several.result.files.length, 0);
});

test('a media server refusal is still treated as an Instagram warning', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'reference-capture-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const w = world({ itemList: listOf(picture(1)) });
  w.publicFetcher = async () => ({ status: 429, headers: {}, bytes: Buffer.alloc(0) });
  await assert.rejects(acquireReference({ url: 'https://www.instagram.com/p/Post1/' }, { directory, ...w }), error => error.safetyStop === true);
});

// The last check, after the real file tools have opened each file.
async function handoff(t, result) {
  const base = await mkdtemp(join(tmpdir(), 'research-kind-check-'));
  const png = join(base, 'fixture.png');
  await run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=32x32', '-frames:v', '1', '-threads', '1', '-y', png], { windowsHide: true, timeout: 15000 });
  const store = new LibraryStore(':memory:');
  t.after(async () => { store.close(); assert.ok(resolve(base).startsWith(resolve(tmpdir())) && basename(base).startsWith('research-kind-check-')); await rm(base, { recursive: true, force: true }); });
  store.import([{ shortcode: 'Post1', url: 'https://www.instagram.com/p/Post1/', title: 'Post', collections: [] }]);
  const h = new ReferenceHandoff({ store, browser: {}, root: join(base, 'handoff'), wait: async () => {},
    acquire: async (job, { directory }) => { const path = join(directory, 'item.source'); await copyFile(png, path); return { files: [{ path, position: 1, full: true }], expected: 1, complete: true, method: 'fixture', meta: {}, ...result }; } });
  await h.sendSelected(['Post1']);
  await h.finished;
  return h.rows()[0];
}

test('the hand-off refuses a file that opens as a picture where Instagram lists a video', async t => {
  const row = await handoff(t, { kinds: { 1: 'video' } });
  assert.equal(row.status, 'Failed');
  assert.equal(row.files.length, 0);
  assert.match(row.reason, /item 1 is a video/i);
});

test('the hand-off accepts a file of the listed kind', async t => {
  const row = await handoff(t, { kinds: { 1: 'image' } });
  assert.equal(row.status, 'Done');
});
