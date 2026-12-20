// Owner, 20 Dec 2026: on the new laptop every hand-off post was marked "The saved copy is missing or no longer opens." because the tool checked
// before the files were copied over. Once the files are back and pass the full check (size, date and SHA-256), the post must count as Done again,
// without contacting Instagram. A file that is still wrong must keep the post Incomplete.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir, copyFile, lstat, utimes } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { LibraryStore } from '../src/store.mjs';
import { ReferenceHandoff } from '../src/reference-handoff.mjs';
import { fileHash, HANDOFF_SCHEMA_VERSION } from '../src/reference-media.mjs';

const run = promisify(execFile);
const MISSING = 'The saved copy is missing or no longer opens.';

async function setup(t) {
  const dir = await mkdtemp(join(tmpdir(), 'research-handoff-test-')), root = join(dir, 'handoff'), picture = join(dir, 'fixture.png');
  await run('ffmpeg', ['-nostdin', '-hide_banner', '-v', 'error', '-f', 'lavfi', '-i', 'color=red:s=32x32', '-frames:v', '1', '-threads', '1', '-y', picture], { windowsHide: true, timeout: 15000 });
  const store = new LibraryStore(':memory:');
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  // Instagram must never be contacted while checking.
  const browser = { collectSaved: async () => { throw Error('Instagram was contacted'); } };
  const h = new ReferenceHandoff({ store, root, browser, audit: async () => ({ posts: [] }), acquire: async () => { throw Error('Instagram was contacted'); } });
  // A post saved earlier: its file is in place and its own index says Done, but the tool's record was marked missing.
  const folder = join(root, 'Back');
  await mkdir(folder, { recursive: true });
  const file = join(folder, 'media-01.png');
  await copyFile(picture, file);
  const info = await lstat(file);
  const files = [{ name: 'media-01.png', position: 1, kind: 'image', bytes: info.size, sha256: await fileHash(file), validatedMtime: info.mtimeMs }];
  const record = { code: 'Back', url: 'https://www.instagram.com/p/Back/', status: 'Incomplete', complete: false, reason: MISSING, expectedItems: 1, files, postedAt: '2026-11-01T00:00:00Z' };
  await writeFile(join(folder, 'index.json'), JSON.stringify({ schemaVersion: HANDOFF_SCHEMA_VERSION, postCode: 'Back', ...record, status: 'Done', complete: true }));
  h.save(record);
  return { h, root, file, store };
}

test('a post marked "missing" becomes Done again once its files pass the full check, with no Instagram call', async (t) => {
  const { h, root } = await setup(t);
  const state = await h.status();
  assert.equal(state.items[0].status, 'Done');
  assert.equal(state.items[0].reason, null);
  assert.equal(state.sent, 1);
  const master = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'));
  assert.equal(master.posts[0].status, 'Done');
  const own = JSON.parse(await readFile(join(root, 'Back', 'index.json'), 'utf8'));
  assert.equal(own.status, 'Done'); assert.equal(own.complete, true);
});

test('a file that no longer matches its SHA-256 keeps the post Incomplete', async (t) => {
  const { h, file } = await setup(t);
  // Same size, different bytes: only the hash can tell.
  const bytes = await readFile(file); bytes[bytes.length - 1] ^= 0xff; await writeFile(file, bytes);
  const row = h.rows()[0]; h.save({ ...row, files: row.files.map((f) => ({ ...f, validatedMtime: undefined })) });
  const state = await h.status();
  assert.equal(state.items[0].status, 'Incomplete');
});

test('a post that is Incomplete for another reason is left alone', async (t) => {
  const { h } = await setup(t);
  h.save({ ...h.rows()[0], reason: 'Item 2 is a video on Instagram, but the saved file was a picture, so it was refused.' });
  assert.equal((await h.status()).items[0].status, 'Incomplete');
});

// Codex review of 802b0bc (P1): a file checked earlier and then swapped for different bytes of the same size and date must not slip through on the
// remembered check; restoring always re-reads the file's SHA-256.
test('restoring re-checks the fingerprint even when the same file was checked before', async (t) => {
  const { h, file } = await setup(t);
  // A whole-second file date, so it can be put back exactly after the swap (Windows keeps sub-millisecond dates otherwise).
  const pinned = new Date('2026-11-30T12:00:00Z');
  await utimes(file, pinned, pinned);
  const row = { ...h.rows()[0] }; row.files = row.files.map((f) => ({ ...f, validatedMtime: undefined })); h.save(row);
  assert.equal(await h.good({ ...row, status: 'Done', complete: true, reason: null }, { anyIndexStatus: true }), true, 'checked once and remembered');
  const bytes = await readFile(file); bytes[bytes.length - 1] ^= 0xff; await writeFile(file, bytes);
  await utimes(file, pinned, pinned);
  const state = await h.status();
  assert.equal(state.items[0].status, 'Incomplete', 'a swapped file never counts as Done');
});

// Codex review of 802b0bc (P2): a scheduled sync or a Retry must restore a recovered post first, never download it again.
test('a scheduled sync and Retry restore a recovered post before anything is downloaded', async (t) => {
  const { root, store } = await setup(t);
  let downloads = 0;
  const h = new ReferenceHandoff({ store, root, browser: { collectSaved: async () => ({ items: [] }) }, audit: async () => ({ posts: [] }), acquire: async () => { downloads++; throw Error('Instagram was contacted'); }, wait: async () => {} });
  h.configure(true);
  await h.sync();
  assert.equal(h.rows()[0].status, 'Done'); assert.equal(downloads, 0);
  const again = new ReferenceHandoff({ store, root, browser: { collectSaved: async () => ({ items: [] }) }, audit: async () => ({ posts: [] }), acquire: async () => { downloads++; throw Error('Instagram was contacted'); }, wait: async () => {} });
  store.setSetting('reference-handoff', { ...again.settings(), enabled: true });
  again.save({ ...again.rows()[0], status: 'Incomplete', complete: false, reason: MISSING });
  await assert.rejects(again.retry('all'), /No failed or incomplete/);
  assert.equal(again.rows()[0].status, 'Done'); assert.equal(downloads, 0);
});

// Codex review of 802b0bc (P2): an index.json written in the old order (by post code) is rewritten newest first, even when every post is healthy.
test('an existing master list in the old order is rewritten newest first', async (t) => {
  const { h, root } = await setup(t);
  await h.status();
  const back = h.rows()[0];
  const folder = join(root, 'Zed'); await mkdir(folder, { recursive: true });
  await copyFile(join(root, 'Back', back.files[0].name), join(folder, back.files[0].name));
  const info = await lstat(join(folder, back.files[0].name));
  const zed = { ...back, code: 'Zed', url: 'https://www.instagram.com/p/Zed/', postedAt: '2026-12-10T00:00:00Z', files: [{ ...back.files[0], validatedMtime: info.mtimeMs }] };
  await writeFile(join(folder, 'index.json'), JSON.stringify({ schemaVersion: HANDOFF_SCHEMA_VERSION, postCode: 'Zed', ...zed }));
  h.save(zed);
  const old = { schemaVersion: HANDOFF_SCHEMA_VERSION, kind: 'personafy-reference-handoff', updatedAt: '2026-11-28T00:00:00Z', posts: ['Back', 'Zed'].map((code) => ({ postCode: code, sourceUrl: `https://www.instagram.com/p/${code}/`, status: 'Done', index: `${code}/index.json` })) };
  await writeFile(join(root, 'index.json'), JSON.stringify(old));
  await h.status();
  const master = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'));
  assert.deepEqual(master.posts.map((p) => p.postCode), ['Zed', 'Back']);
});

// Codex review of e4911cf (P1): opening the dashboard must never drop a post that is on disk but not (yet) in this computer's database, for example
// on a new computer whose database is still being restored. Only a list holding exactly the known posts, in the old order, is rewritten.
test('a master list with posts this database does not know is never rewritten by a status check', async (t) => {
  const { h, root } = await setup(t);
  await h.status();
  const master = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'));
  master.posts.push({ postCode: 'OnlyOnDisk', sourceUrl: 'https://www.instagram.com/p/OnlyOnDisk/', status: 'Done', index: 'OnlyOnDisk/index.json' });
  await writeFile(join(root, 'index.json'), JSON.stringify(master));
  await h.status();
  const after = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'));
  assert.ok(after.posts.some((p) => p.postCode === 'OnlyOnDisk'), 'the disk-only post is still listed');
});

// Codex review of e4911cf (P2) and 4a604f4 (P2, P3): a post is Done again only once its own index.json has been rewritten. If that write fails, it
// stays Incomplete for a later local repair, and no sync or Retry downloads it again, since its files are fine. The failure is injected, so the test
// works the same on every system.
test('a post whose own index cannot be rewritten stays Incomplete and is never downloaded again', async (t) => {
  const { root, store } = await setup(t);
  let downloads = 0, failWrites = true;
  // The saved-posts scan offers the post again unless it is known as handled.
  // A realistic scan item (Codex review of 1decbcf), and a record of whether the scan was told the post is already handled.
  const seen = [];
  const browser = { collectSaved: async ({ known }) => { seen.push(known('Back')); return { items: [{ shortcode: 'Back', url: 'https://www.instagram.com/p/Back/', originalUrl: 'https://www.instagram.com/p/Back/', caption: '' }] }; } };
  const h = new ReferenceHandoff({ store, root, browser, audit: async () => ({ posts: [] }), acquire: async () => { downloads++; throw Error('Instagram was contacted'); }, wait: async () => {},
    writePostIndex: async (path, value) => { if (failWrites) throw Object.assign(Error('locked'), { code: 'EBUSY' }); const { atomicJSON } = await import('../src/reference-media.mjs'); return atomicJSON(path, value); } });
  assert.equal((await h.status()).items[0].status, 'Incomplete');
  h.configure(true);
  await h.sync();
  assert.equal(h.settings().enabled, true, 'the sync finished normally (a failed sync turns the hand-off off)');
  assert.match(h.settings().message, /Reference check finished/);
  assert.deepEqual(seen, [true], 'the scan was told the post is already handled');
  assert.equal(downloads, 0, 'its files are fine, so nothing is downloaded');
  assert.equal(h.rows()[0].reason, MISSING, 'still repairable locally');
  await assert.rejects(h.retry('all'), /No failed or incomplete/);
  assert.equal(downloads, 0);
  failWrites = false;
  assert.equal((await h.status()).items[0].status, 'Done', 'repaired once the index can be written');
});

// Codex review of 4a604f4 (P1): every rewrite of the master list keeps posts listed on disk that this database does not know, including the rewrite
// after a restore and the one after a post is found missing.
async function addDiskOnly(root) {
  const masterPath = join(root, 'index.json');
  let master; try { master = JSON.parse(await readFile(masterPath, 'utf8')); } catch { master = { schemaVersion: HANDOFF_SCHEMA_VERSION, kind: 'personafy-reference-handoff', posts: [] }; }
  master.posts.push({ postCode: 'OnlyOnDisk', sourceUrl: 'https://www.instagram.com/p/OnlyOnDisk/', status: 'Done', index: 'OnlyOnDisk/index.json', postedAt: '2020-01-01T00:00:00Z' });
  await writeFile(masterPath, JSON.stringify(master));
}
test('a restore keeps disk-only posts in the master list', async (t) => {
  const { h, root } = await setup(t);
  await addDiskOnly(root);
  assert.equal((await h.status()).items[0].status, 'Done', 'the restore ran');
  const master = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'));
  assert.deepEqual(master.posts.map((p) => p.postCode), ['Back', 'OnlyOnDisk']);
});
test('finding a post missing keeps disk-only posts in the master list', async (t) => {
  const { h, root, file } = await setup(t);
  await h.status();
  await addDiskOnly(root);
  await rm(file);
  assert.equal((await h.status()).items[0].status, 'Incomplete', 'the post was found missing');
  const master = JSON.parse(await readFile(join(root, 'index.json'), 'utf8'));
  assert.ok(master.posts.some((p) => p.postCode === 'OnlyOnDisk'));
});

// Codex review of 1decbcf (P1): a master list that exists but cannot be read is never replaced; only a missing one counts as empty.
test('a master list that cannot be read is left untouched', async (t) => {
  const { h, root } = await setup(t);
  const masterPath = join(root, 'index.json');
  await writeFile(masterPath, '{ "posts": [ {"postCode": "OnlyOnDisk"');
  await assert.rejects(h.index(), /master list/i);
  assert.equal(await readFile(masterPath, 'utf8'), '{ "posts": [ {"postCode": "OnlyOnDisk"', 'the file was not replaced');
  await h.status();
  assert.equal(await readFile(masterPath, 'utf8'), '{ "posts": [ {"postCode": "OnlyOnDisk"', 'a status check does not replace it either');
});
