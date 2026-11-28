// Pins the version number written into every Personafy hand-off index file, so the
// master list, the per-post files and the old converter script cannot drift apart.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, unlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryStore } from '../src/store.mjs';
import { ReferenceHandoff } from '../src/reference-handoff.mjs';

// The current hand-off format. Change this only together with the format itself
// and docs/PERSONAFY_REFERENCE_HANDOFF.md.
const CURRENT_VERSION = 2;
const readJson = async path => JSON.parse(await readFile(path, 'utf8'));

// A hand-off with a stand-in download and stand-in file check (no network, no ffmpeg).
async function setup(t, { fail = false } = {}) {
  const base = await mkdtemp(join(tmpdir(), 'research-schema-'));
  const store = new LibraryStore(':memory:');
  t.after(async () => { store.close(); await rm(base, { recursive: true, force: true }); });
  const handoff = new ReferenceHandoff({
    store, browser: {}, root: join(base, 'handoff'),
    audit: async () => ({ posts: [] }), wait: async () => {},
    validate: async () => ({ kind: 'image', extension: 'png', mime: 'image/png', bytes: 3, width: 1, height: 1, durationSeconds: null }),
    acquire: async (job, { directory }) => {
      if (fail) throw Error('Download failed');
      const path = join(directory, 'one.source');
      await writeFile(path, 'abc');
      return { files: [{ path, position: 1 }], expected: 1, complete: true, method: 'fixture', meta: { caption: 'Caption' } };
    },
  });
  store.import([{ shortcode: 'Post1', url: 'https://www.instagram.com/p/Post1/', title: 'Post', collections: [] }]);
  const send = async () => { await handoff.sendSelected(['Post1']); await handoff.finished; };
  return { handoff, send, master: () => readJson(join(handoff.root, 'index.json')), post: () => readJson(join(handoff.root, 'Post1', 'index.json')) };
}

test('master and per-post indexes of a successful send use schema version 2', async t => {
  const x = await setup(t);
  await x.send();
  assert.equal((await x.master()).schemaVersion, CURRENT_VERSION, 'master index');
  const post = await x.post();
  assert.equal(post.schemaVersion, CURRENT_VERSION, 'per-post index');
  assert.equal(post.postType, 'photo');
  assert.equal(post.files.length, 1);
  assert.equal((await x.master()).posts[0].postType, 'photo');
});

test('a record flipped to Incomplete keeps schema version 2', async t => {
  const x = await setup(t);
  await x.send();
  await unlink(join(x.handoff.root, 'Post1', (await x.post()).files[0].name));
  await x.handoff.status();
  assert.equal((await x.post()).status, 'Incomplete');
  assert.equal((await x.post()).schemaVersion, CURRENT_VERSION);
  assert.equal((await x.master()).schemaVersion, CURRENT_VERSION);
});

test('a failed send writes schema version 2', async t => {
  const x = await setup(t, { fail: true });
  await x.send();
  assert.equal((await x.post()).status, 'Failed');
  assert.equal((await x.post()).schemaVersion, CURRENT_VERSION);
  assert.equal((await x.master()).schemaVersion, CURRENT_VERSION);
});

// The converter runs against the real folder as soon as it is loaded, so it is
// checked by reading its text rather than by running it.
test('no writer or converter hard-codes its own version number', async () => {
  const shared = await import('../src/reference-media.mjs');
  assert.equal(shared.HANDOFF_SCHEMA_VERSION, CURRENT_VERSION);
  for (const file of ['../src/reference-handoff.mjs', '../scripts/convert-handoff-link-only.mjs']) {
    const text = await readFile(new URL(file, import.meta.url), 'utf8');
    assert.doesNotMatch(text, /schemaVersion\s*:\s*\d/, file + ' must use the shared constant');
    assert.match(text, /schemaVersion\s*:\s*HANDOFF_SCHEMA_VERSION/, file);
  }
});
