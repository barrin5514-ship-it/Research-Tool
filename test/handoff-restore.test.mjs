// Owner, 20 Dec 2026: on the new laptop every hand-off post was marked "The saved copy is missing or no longer opens." because the tool checked
// before the files were copied over. Once the files are back and pass the full check (size, date and SHA-256), the post must count as Done again,
// without contacting Instagram. A file that is still wrong must keep the post Incomplete.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile, writeFile, mkdir, copyFile, lstat } from 'node:fs/promises';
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
  return { h, root, file };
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
