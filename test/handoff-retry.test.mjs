// Retry must really retry, say what happened, go slowly, and name problems correctly.
// Instagram, downloads and file checks are stand-ins; nothing here uses the network.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, writeFile, readFile, mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryStore } from '../src/store.mjs';
import { ReferenceHandoff } from '../src/reference-handoff.mjs';
import { acquireReference } from '../src/reference-acquisition.mjs';

const url = code => 'https://www.instagram.com/p/' + code + '/';
const MINUTE = 60_000;

const goodDownload = async (job, { directory }) => {
  const path = join(directory, 'one.source');
  await writeFile(path, 'abc');
  return { files: [{ path, position: 1 }], expected: 1, complete: true, method: 'fixture', meta: { caption: 'Caption' } };
};

// A hand-off with some posts already marked Failed. By default Personafy already
// "has" every one of them, which is the situation on the owner's computer.
async function setup(t, { codes = ['One', 'Two'], manual = true, inPersonafy = codes, acquire = goodDownload, browser = {} } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'research-retry-'));
  const store = new LibraryStore(':memory:');
  t.after(async () => { store.close(); await rm(base, { recursive: true, force: true }); });
  const waits = [], tried = [];
  const handoff = new ReferenceHandoff({
    store, browser, root: join(base, 'handoff'),
    audit: async () => ({ posts: inPersonafy.map(code => ({ code, good: false })), checkedAt: '2026-11-28T00:00:00Z' }),
    wait: async ms => { waits.push(ms); },
    validate: async () => ({ kind: 'image', extension: 'png', mime: 'image/png', bytes: 3, width: 1, height: 1, durationSeconds: null }),
    acquire: async (job, options) => { tried.push(job.code); return acquire(job, options); },
  });
  store.setSetting('reference-handoff-handled', { codes: inPersonafy });
  for (const code of codes) handoff.save({ code, url: url(code), status: 'Failed', manual, attempts: 1, files: [], reason: 'old reason' });
  handoff.configure(true);
  const statuses = () => Object.fromEntries(handoff.rows().map(r => [r.code, r.status]));
  const retry = async (id = 'all') => { const reply = await handoff.retry(id); await handoff.finished; return reply; };
  return { handoff, store, waits, tried, statuses, retry };
}

test('Retry really retries hand-picked posts, even ones Personafy already has', async t => {
  const x = await setup(t);
  await x.retry('all');
  assert.deepEqual(x.tried, ['One', 'Two']);
  assert.deepEqual(x.statuses(), { One: 'Done', Two: 'Done' });
});

test('the Retry button for one post retries that post', async t => {
  const x = await setup(t);
  await x.retry('Two');
  assert.deepEqual(x.tried, ['Two']);
});

test('an automatic record Personafy already has is not downloaded, and says why', async t => {
  const x = await setup(t, { codes: ['Auto'], manual: false, inPersonafy: [] });
  // Personafy gains the post after the hand-off first failed.
  x.handoff.audit = async () => ({ posts: [{ code: 'Auto', good: true }], checkedAt: '2026-11-28T00:00:00Z' });
  await x.retry('all');
  assert.deepEqual(x.tried, []);
  assert.match(x.handoff.rows()[0].reason, /Personafy already has this post/);
  assert.match(x.handoff.settings().message, /0 of 1/);
});

test('when a retry ends, the dashboard says what happened', async t => {
  const x = await setup(t, { acquire: async (job, options) => { if (job.code === 'Two') throw Error('Download failed'); return goodDownload(job, options); } });
  await x.retry('all');
  assert.match(x.handoff.settings().message, /^Retry finished: 1 of 2 sent, 1 not sent\./);
});

test('posts are sent at a slow pace: a minute between posts, none after the last', async t => {
  const x = await setup(t, { codes: ['One', 'Two', 'Three'] });
  await x.retry('all');
  assert.deepEqual(x.waits, [MINUTE, MINUTE]);
});

test('hand-picked sends wait 20 seconds between posts, the same as the older references button', async t => {
  const x = await setup(t);
  await x.handoff.sendSelected(['One', 'Two'].map(code => { x.store.import([{ shortcode: code, url: url(code), title: code, collections: [] }]); return code; }));
  await x.handoff.finished;
  assert.deepEqual(x.waits, [20_000]);
});

test('posts picked while a send is running join the line, and show as on their way', async t => {
  let x, seen;
  const add = code => x.store.import([{ shortcode: code, url: url(code), title: code, collections: [] }]);
  x = await setup(t, { codes: ['One'], acquire: async (job, options) => { if (job.code === 'One') { const reply = await x.handoff.sendSelected(['Two', 'One']); assert.match(reply.message, /Added 1 post /); seen = (await x.handoff.status()).sending; } return goodDownload(job, options); } });
  add('One'); add('Two');
  await x.handoff.sendSelected(['One']);
  await x.handoff.finished;
  assert.deepEqual(seen.sort(), ['One', 'Two']);
  assert.deepEqual(x.statuses(), { One: 'Done', Two: 'Done' });
  assert.match(x.handoff.settings().message, /2 of 2 sent/);
  assert.equal(x.store.get('Two').sentTo.to, 'Personafy');
  assert.deepEqual((await x.handoff.status()).sending, []);
});

// A post that Instagram lists as one video.
const oneVideo = { itemList: { itemCount: 1, items: [{ position: 1, kind: 'video', url: null, hasAudio: false }] }, hasVideo: true };

test('inside one post there is a pause before the page is opened a second time', async t => {
  const order = [];
  const directory = await mkdtemp(join(tmpdir(), 'research-pause-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  await acquireReference({ url: url('Pic') }, {
    directory,
    fetcher: async () => { throw Error('Cobalt is not running'); },
    // The video cannot be downloaded, so the page has to be opened again to record it.
    publicFetcher: async () => ({ status: 404, headers: {}, bytes: Buffer.alloc(0) }),
    pause: async () => { order.push('pause'); },
    browser: {
      referenceMetadata: async () => { order.push('read page'); return oneVideo; },
      captureReference: async () => { order.push('open page again'); return { kind: 'video', partial: true, bytes: Buffer.alloc(0) }; },
    },
  });
  assert.deepEqual(order, ['read page', 'pause', 'open page again']);
});

test('the real hand-off asks for a 20 second pause inside each post', async t => {
  const x = await setup(t, { codes: ['One'], acquire: async (job, options) => { await options.pause(); return goodDownload(job, options); } });
  await x.retry('all');
  assert.deepEqual(x.waits, [20_000]);
});

test('an Instagram warning stops the retry, keeps the rest untouched, and says what was seen', async t => {
  const x = await setup(t, { codes: ['One', 'Two'], acquire: async () => { throw Object.assign(Error('Instagram access check.'), { safetyStop: true, signal: 'a password box (sign-in page)' }); } });
  await x.retry('all');
  assert.deepEqual(x.tried, ['One']);
  assert.match(x.handoff.rows().find(r => r.code === 'One').reason, /password box \(sign-in page\)/);
  assert.equal(x.handoff.rows().find(r => r.code === 'Two').reason, 'old reason');
  assert.match(x.handoff.settings().message, /^Retry stopped after 1 of 2/);
  assert.equal(x.handoff.settings().enabled, false);
});

test('three posts in a row with nothing saved stop the run', async t => {
  const x = await setup(t, { codes: ['A01', 'A02', 'A03', 'A04'], acquire: async () => { throw Error('Download failed'); } });
  await x.retry('all');
  assert.deepEqual(x.tried, ['A01', 'A02', 'A03']);
  assert.match(x.handoff.settings().message, /three posts in a row/i);
});

test('a busy or open sign-in browser is not reported as "sign-in required"', async t => {
  // These are the tool's own browser messages. They mention sign-in, but Instagram said nothing.
  for (const message of ['Close the Research Agent sign-in browser, then retry.', 'Research Agent browser is busy. Close its sign-in window before processing.']) {
    const x = await setup(t, { codes: ['One'], acquire: async () => { throw Object.assign(Error(message), { code: 'BROWSER_BUSY' }); } });
    await x.retry('all');
    assert.match(x.handoff.rows()[0].reason, /own Instagram browser was open or busy/);
    assert.doesNotMatch(x.handoff.rows()[0].reason, /sign-in is required/);
  }
});

test('a post page that fails to load is not called an Instagram security warning', async () => {
  const failing = message => acquireReference({ url: url('Pic') }, { directory: tmpdir(), publicFetcher: async () => {}, browser: { referenceMetadata: async () => { throw Error(message); } } });
  await assert.rejects(failing('Saved page timed out.'), error => !error.safetyStop && /Saved page timed out/.test(error.message));
  // Anything that looks like a login or limit is still treated as a warning.
  await assert.rejects(failing('login'), error => error.safetyStop === true);
});

test('a real warning keeps the detail of what was seen', async () => {
  const warned = Object.assign(Error('Instagram access check.'), { safetyStop: true, signal: 'a CAPTCHA' });
  await assert.rejects(acquireReference({ url: url('Pic') }, { directory: tmpdir(), publicFetcher: async () => {}, browser: { referenceMetadata: async () => { throw warned; } } }), error => error.safetyStop && error.signal === 'a CAPTCHA');
});

test('Retry still works after Stop was pressed earlier', async t => {
  const x = await setup(t, { codes: ['One'] });
  x.handoff.stop();
  await x.retry('all');
  assert.deepEqual(x.tried, ['One']);
});

test('each kind of Instagram warning is named in plain words', async () => {
  const { accessSignal } = await import('../src/saved-sync.mjs');
  assert.match(accessSignal({ path: '/accounts/login/' }), /login or security-check page/);
  assert.match(accessSignal({ password: true }), /password box/);
  assert.match(accessSignal({ captcha: true }), /CAPTCHA/);
  assert.match(accessSignal({ blocked: true }), /refused a request/);
  assert.match(accessSignal({ dialog: true }), /pop-up/);
  assert.equal(accessSignal({ path: '/p/abc/', text: 'A normal post' }), null);
});

test('a busy browser during a video recording is passed on, not blamed on Instagram', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'research-busy-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const busy = Object.assign(Error('Close the Research Agent sign-in browser, then retry.'), { code: 'BROWSER_BUSY' });
  await assert.rejects(acquireReference({ url: url('Pic') }, {
    directory, publicFetcher: async () => ({ status: 404, headers: {}, bytes: Buffer.alloc(0) }), fetcher: async () => { throw Error('Cobalt is not running'); },
    browser: { referenceMetadata: async () => oneVideo, captureReference: async () => { throw busy; } },
  }), error => error.code === 'BROWSER_BUSY');
});

// Codex review of 384a9b8 (P1): if the master list cannot be read, a download that finished stays Done (its own index too), so it is never fetched
// again; the damaged master list is left as it is.
test('a finished download stays Done when the master list cannot be read', async t => {
  const x = await setup(t, { codes: ['One'] });
  await mkdir(x.handoff.root, { recursive: true });
  const master = join(x.handoff.root, 'index.json');
  await writeFile(master, '{ broken');
  await x.retry('One');
  assert.equal(x.statuses().One, 'Done');
  const own = JSON.parse(await readFile(join(x.handoff.root, 'One', 'index.json'), 'utf8'));
  assert.equal(own.status, 'Done');
  assert.equal(await readFile(master, 'utf8'), '{ broken', 'the damaged master list is untouched');
  // Codex review of ac10c5d: the final message still says the master list needs attention, instead of only "sent".
  assert.match(x.handoff.settings().message, /master list/i);
  assert.match(x.handoff.settings().message, /1 of 1 sent/);
});

// Codex review of 384a9b8 (P2): a master list that is valid JSON but not a list object (null, false, 0, "") is not "missing" and is never replaced.
test('a master list holding null, false, 0 or "" is never replaced', async t => {
  const x = await setup(t, { codes: ['One'] });
  await mkdir(x.handoff.root, { recursive: true });
  const master = join(x.handoff.root, 'index.json');
  for (const value of ['null', 'false', '0', '""']) {
    await writeFile(master, value);
    await assert.rejects(x.handoff.index(), /master list/i, value);
    assert.equal(await readFile(master, 'utf8'), value, value);
  }
});

// Codex review of 43062b9 (P3): a master-list problem that clears up during the run is not reported at the end.
test('a temporary master-list problem that clears up is not reported at the end', async t => {
  const x = await setup(t, { codes: ['One', 'Two'] });
  await mkdir(x.handoff.root, { recursive: true });
  const master = join(x.handoff.root, 'index.json');
  await writeFile(master, '{ broken');
  const original = x.handoff.acquire;
  x.handoff.acquire = async (job, options) => { const out = await original(job, options); if (job.code === 'Two') await rm(master, { force: true }); return out; };
  await x.retry('all');
  assert.deepEqual(x.statuses(), { One: 'Done', Two: 'Done' });
  assert.doesNotMatch(x.handoff.settings().message, /master list/i);
});

test('posts picked during a batch wait in line, survive a restart, can be taken out, and go when the batch ends', async t => {
  let busy = true;
  const x = await setup(t, { codes: ['One', 'Two', 'Three'] });
  x.handoff.isBusy = () => busy;
  for (const code of ['One', 'Two', 'Three']) x.store.import([{ shortcode: code, url: url(code), title: code, collections: [] }]);
  const reply = await x.handoff.sendSelected(['One', 'Two', 'Three']);
  assert.match(reply.message, /^3 posts will go to Personafy when the current work finishes/);
  assert.deepEqual((await x.handoff.status()).sending.sort(), ['One', 'Three', 'Two']);
  assert.equal(await x.handoff.sendWaiting(), false, 'nothing starts while the batch runs');
  assert.deepEqual(x.tried, []);
  // The line is saved in the library, so a restart does not lose it.
  assert.deepEqual(x.store.setting('personafy-waiting', []), ['One', 'Two', 'Three']);
  x.handoff.takeOut('Three');
  busy = false;
  assert.equal(await x.handoff.sendWaiting(), true);
  await x.handoff.finished;
  assert.deepEqual(x.tried, ['One', 'Two']);
  assert.equal(await x.handoff.sendWaiting(), false);
  // Sending a post again that Personafy already has says so, also during a batch.
  busy = true;
  assert.match((await x.handoff.sendSelected(['One'])).message, /already has this post/);
  assert.deepEqual((await x.handoff.status()).sending, []);
});

test('a waiting post that cannot start comes back with the reason instead of vanishing', async t => {
  let busy = true;
  const x = await setup(t, { codes: ['One'], browser: { requireCapture: async () => { throw Error('The browser helper is missing.'); } } });
  x.handoff.isBusy = () => busy;
  x.store.import([{ shortcode: 'One', url: url('One'), title: 'One', collections: [] }]);
  await x.handoff.sendSelected(['One']);
  busy = false;
  await x.handoff.sendWaiting();
  assert.deepEqual((await x.handoff.status()).sending, []);
  assert.match(x.handoff.rows()[0].reason, /browser helper is missing/);
});
