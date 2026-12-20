// Guards for the PUBLIC repository. Failure messages name files only, never the private
// text itself, because test output is saved in docs/.
import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const ROOT = fileURLToPath(new URL('..', import.meta.url));
// Only files Git tracks (and that still exist) would be published.
const tracked = () => execFileSync('git', ['-C', ROOT, 'ls-files', '-z'], { encoding: 'utf8' }).split('\0').filter(file => file && existsSync(join(ROOT, file)));
const textFiles = () => tracked().filter(file => !file.startsWith('public/vendor/')).map(file => ({ file, buffer: readFileSync(join(ROOT, file)) }))
  .filter(entry => !entry.buffer.includes(0)).map(entry => ({ file: entry.file, text: entry.buffer.toString('utf8') }));
const none = (offenders, what) => assert.equal(offenders.length, 0, `${what}: ${offenders.join(', ')}`);

test('no screenshots, photos or videos are tracked', () => {
  none(tracked().filter(file => /\.(png|jpe?g|gif|webp|bmp|heic|avif|mp4|mov|webm|pdf)$/i.test(file)), 'Picture or video files in the repo');
});

test('no tracked file names a real Windows user folder', () => {
  // "<you>" is the generic stand-in used in documents.
  const folder = /(?:[A-Za-z]:(?:\\{1,4}|\/)Users(?:\\{1,4}|\/)|\/c\/Users\/|C--Users-)(?!<|you\b|Public\b)[A-Za-z0-9._]+/i;
  none(textFiles().filter(entry => folder.test(entry.text)).map(entry => entry.file), 'Personal folder paths');
});

test('the default folders still follow the signed-in user\'s home folder', async () => {
  const home = homedir().replace(/\\/g, '/') + '/';
  const { DEFAULT_PERSONAFY_MEDIA_DIR } = await import('../src/personafy-capture.mjs');
  const { PERSONAFY_REFERENCE_DB, PERSONAFY_MEDIA_ROOT } = await import('../src/personafy-references.mjs');
  const { HANDOFF_ROOT } = await import('../src/reference-media.mjs');
  assert.equal(DEFAULT_PERSONAFY_MEDIA_DIR, home + 'Documents/Codex/BoloApps/Persona Phi/src/media/');
  assert.equal(PERSONAFY_REFERENCE_DB, home + 'Documents/Codex/BoloApps/Persona Phi/data/personafy.db');
  assert.equal(PERSONAFY_MEDIA_ROOT, home + 'Documents/Codex/BoloApps/Persona Phi/data/media');
  assert.equal(HANDOFF_ROOT, home + 'Documents/Personafy-Handoff/references');
});

const library = join(ROOT, '.research-data/library.sqlite');
test('no tracked file holds a post code from the saved library', { skip: !existsSync(library) && 'there is no local library on this computer' }, () => {
  const db = new DatabaseSync(library, { readOnly: true });
  const codes = new Set();
  try {
    for (const row of db.prepare('SELECT url FROM videos').all()) {
      const code = /instagram\.com\/(?:[A-Za-z0-9._]+\/)?(?:p|reel|reels|tv)\/([A-Za-z0-9_-]{9,})/.exec(String(row.url))?.[1];
      if (code && !/synthetic|fixture|example/i.test(code)) codes.add(code);
    }
  } finally { db.close(); }
  const offenders = textFiles().filter(entry => (entry.text.match(/[A-Za-z0-9_-]{9,}/g) || []).some(word => codes.has(word))).map(entry => entry.file);
  none(offenders, 'Files holding saved post codes');
});

test('private, session and cookie files are ignored by Git', () => {
  for (const path of ['.env', '.env.local', '.research-data/library.sqlite', '.research-data/browser-profiles/instagram/Default/Network/Cookies',
    'local-private/post-codes.json', 'cookies.json', 'cookies.txt', 'data/instagram-cookies.json', 'instagram-session.json', 'storageState.json', 'capture.har', 'server.pem', 'library.sqlite']) {
    assert.equal(spawnSync('git', ['-C', ROOT, 'check-ignore', '-q', '--no-index', path]).status, 0, path + ' is not ignored');
  }
  // The example file carries no real values and stays tracked.
  assert.notEqual(spawnSync('git', ['-C', ROOT, 'check-ignore', '-q', '--no-index', '.env.example']).status, 0);
});

test('one-off scripts read real post codes from a private file and explain when it is missing', async () => {
  const { localPost } = await import('../scripts/local-posts.mjs');
  const folder = await mkdtemp(join(tmpdir(), 'local-posts-'));
  try {
    const file = join(folder, 'test-posts.json');
    assert.throws(() => localPost('demo', file), /test-posts\.json/);
    await writeFile(file, JSON.stringify({ demo: 'MadeUpCode1', bad: '../x' }));
    assert.equal(localPost('demo', file), 'MadeUpCode1');
    assert.throws(() => localPost('bad', file), /bad/);
    assert.throws(() => localPost('absent', file), /absent/);
  } finally { await rm(folder, { recursive: true, force: true }); }
});
