// 25 Dec 2026: a batch failed on all ten posts because Instagram no longer shows videos to a browser that is not signed in.
// The reference hand-off downloads the file listed on the signed-in post page; the batch now does the same before giving up.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm } from 'node:fs/promises';
import { join, resolve } from 'node:path';
import { createBrowserFallback } from '../src/browser-fallback.mjs';
import { failedReason } from '../public/result-view.mjs';

const mp4 = Buffer.concat([Buffer.from([0, 0, 0, 24]), Buffer.from('ftypisom'), Buffer.from('pretend video')]);
const jpeg = Buffer.concat([Buffer.from([0xff, 0xd8, 0xff, 0xe0]), Buffer.alloc(20)]);
const listed = (...items) => ({ itemList: { items: items.map((item, i) => ({ position: i + 1, ...item })) } });

async function setup(t, { page, bytes = mp4, status = 200, confirmed = true } = {}) {
  const root = await mkdtemp(resolve('.processor-test-post-file-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const attemptPath = join(root, 'attempt');
  await mkdir(attemptPath);
  const seen = { pages: 0, files: [], anonymous: 0 };
  const controller = await createBrowserFallback({
    dataRoot: join(root, 'profiles'), browserPath: 'stand-in-browser', profileProcesses: async () => ({ all: [] }), ytDlp: null, wait: async () => {},
    readPost: async () => { seen.pages++; if (page instanceof Error) throw page; return page; },
    fetchFile: async url => { seen.files.push(url); return { status, bytes, headers: {} }; },
    // What Instagram does now to a browser that is not signed in.
    capture: { async capture() { seen.anonymous++; throw Error('No playable video was found.'); } },
  });
  if (confirmed) await controller.confirm();
  const inputPath = join(attemptPath, 'input.mp4');
  return { seen, inputPath, get: () => controller.acquire({ job: { url: 'https://www.instagram.com/p/Test123/' }, attemptPath, inputPath }) };
}

test('a signed-in tool saves the video file Instagram lists for the post', async t => {
  const x = await setup(t, { page: listed({ kind: 'video', url: 'https://cdn.example/v.mp4' }) });
  assert.deepEqual(await x.get(), { bytes: mp4.length, method: 'instagram_post_file' });
  assert.deepEqual(await readFile(x.inputPath), mp4);
  assert.equal(x.seen.anonymous, 0);
});

test('a mixed post uses its first video, and a pictures-only post says so plainly', async t => {
  const mixed = await setup(t, { page: listed({ kind: 'image', url: 'https://cdn.example/a.jpg' }, { kind: 'video', url: 'https://cdn.example/b.mp4' }) });
  await mixed.get();
  assert.deepEqual(mixed.seen.files, ['https://cdn.example/b.mp4']);
  const photos = await setup(t, { page: listed({ kind: 'image', url: 'https://cdn.example/a.jpg' }) });
  await assert.rejects(photos.get(), { code: 'NO_VIDEO' });
  assert.equal(photos.seen.files.length, 0);
  assert.match(failedReason({ status: 'failed', error: 'NO_VIDEO' }), /pictures only/i);
});

test('a warning from Instagram stops the post and tries nothing else', async t => {
  for (const options of [{ page: Object.assign(Error('Instagram access check.'), { safetyStop: true }) }, { page: listed({ kind: 'video', url: 'https://cdn.example/v.mp4' }), status: 429 }]) {
    const x = await setup(t, options);
    await assert.rejects(x.get(), { code: 'INSTAGRAM_LOGIN_REQUIRED' });
    assert.equal(x.seen.anonymous, 0);
  }
});

test('a wrong or missing file falls back to the older way, and a picture is never kept as the video', async t => {
  for (const options of [{ page: listed({ kind: 'video', url: 'https://cdn.example/v.mp4' }), bytes: jpeg }, { page: { itemList: null } }, { page: Error('Saved page timed out.') }]) {
    const x = await setup(t, options);
    await assert.rejects(x.get(), { code: 'BROWSER_CAPTURE_FAILED' });
    assert.equal(x.seen.anonymous, 1);
  }
});

test('without a confirmed sign-in the signed-in page is never opened', async t => {
  const x = await setup(t, { page: listed({ kind: 'video', url: 'https://cdn.example/v.mp4' }), confirmed: false });
  await assert.rejects(x.get());
  assert.equal(x.seen.pages, 0);
});
