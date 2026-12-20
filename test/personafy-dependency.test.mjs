// The Research Tool borrows a few capture files from the Personafy folder. If they are
// moved or changed, the dashboard must still start and say plainly what is missing.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { existsSync } from 'node:fs';
import { cp, mkdtemp, mkdir, rm, writeFile } from 'node:fs/promises';
import { createServer } from 'node:net';
import { tmpdir,homedir} from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { createBrowserFallback } from '../src/browser-fallback.mjs';
import { createApp } from '../src/server.mjs';
import { LibraryStore } from '../src/store.mjs';
import { ResearchQueue } from '../src/queue.mjs';
import { acquireReference } from '../src/reference-acquisition.mjs';
import { ReferenceHandoff } from '../src/reference-handoff.mjs';

const ROOT = resolve(fileURLToPath(new URL('..', import.meta.url)));
// Built from the signed-in user's home folder, so no personal name is written here.
const REAL_DIR = `${homedir().replace(/\\/g, '/')}/Documents/Codex/BoloApps/Persona Phi/src/media/`;
const NAMES_THE_PROBLEM = /Personafy capture file .*browser-capture\.ts/;
const isDependencyError = error => error.code === 'PERSONAFY_CAPTURE_UNAVAILABLE' && /Personafy capture file/.test(error.message);

const freePort = () => new Promise(done => {
  const probe = createServer();
  probe.listen(0, '127.0.0.1', () => { const { port } = probe.address(); probe.close(() => done(port)); });
});

// Starts the real server from a throw-away copy of the project, so the real library
// and settings are never opened.
test('with the Personafy files hidden, the whole server still starts and names the problem', async t => {
  const copy = await mkdtemp(join(tmpdir(), 'research-nodep-'));
  await Promise.all(['src', 'public', 'package.json'].map(name => cp(join(ROOT, name), join(copy, name), { recursive: true })));
  const port = await freePort();
  const env = { ...process.env, RESEARCH_PORT: String(port), RESEARCH_WINDOWS_EXTRACTION: '0' };
  delete env.DEEPSEEK_API_KEY;
  delete env.RESEARCH_PERSONAFY_MEDIA_DIR;
  const child = spawn(process.execPath, ['--import', pathToFileURL(join(ROOT, 'test', 'fixtures', 'hide-personafy.mjs')).href, 'src/server.mjs'], { cwd: copy, env, windowsHide: true });
  let output = '';
  child.stdout.on('data', chunk => { output += chunk; });
  child.stderr.on('data', chunk => { output += chunk; });
  const exited = new Promise(done => child.once('exit', done));
  t.after(async () => { child.kill(); await exited; await rm(copy, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); });
  for (let i = 0; i < 300 && !output.includes('Research Library: http') && child.exitCode === null; i++) await delay(100);
  assert.equal(child.exitCode, null, 'the server must keep running. Output:\n' + output);
  assert.match(output, /Research Library: http/);
  assert.match(output, NAMES_THE_PROBLEM, 'the start-up window names the missing file');
  const state = await (await fetch(`http://127.0.0.1:${port}/api/state`)).json();
  assert.equal(state.application, 'instagram-research-library');
  assert.equal(state.instagramBrowser.available, false);
  assert.match(state.instagramBrowser.error, NAMES_THE_PROBLEM);
});

async function missingSession(t, captureDir) {
  const dataRoot = await mkdtemp(resolve('.processor-test-nodep-'));
  t.after(() => rm(dataRoot, { recursive: true, force: true }));
  return createBrowserFallback({ dataRoot, captureDir, ytDlp: null });
}

test('missing files: every browser feature fails with the same plain explanation', async t => {
  const session = await missingSession(t, join(tmpdir(), 'no-such-personafy-folder'));
  const status = await session.status();
  assert.equal(status.available, false);
  assert.match(status.error, NAMES_THE_PROBLEM);
  const url = 'https://www.instagram.com/p/Test123/';
  const calls = [
    () => session.connect(), () => session.confirm(), () => session.requireCapture(),
    () => session.collectSaved({ known: () => false, active: () => true }),
    () => session.referenceMetadata(url),
    () => session.captureReference(url), () => session.postPreview(url),
    () => session.acquire({ job: { url }, attemptPath: '.', inputPath: 'x' }),
  ];
  for (const call of calls) await assert.rejects(call(), isDependencyError);
});

test('files that changed shape are reported the same way, not as a crash', async t => {
  const folder = await mkdtemp(join(tmpdir(), 'research-changed-dep-'));
  t.after(() => rm(folder, { recursive: true, force: true }));
  await mkdir(folder, { recursive: true });
  await writeFile(join(folder, 'browser-capture.ts'), 'export const somethingElse: number = 1;\n');
  await writeFile(join(folder, 'devtools-browser.ts'), 'export const somethingElse: number = 1;\n');
  const session = await missingSession(t, folder);
  const status = await session.status();
  assert.equal(status.available, false);
  assert.match(status.error, /browser-capture\.ts.*findSignInBrowser/);
});

test('missing files: the dashboard works, and Instagram actions explain themselves', async t => {
  const session = await missingSession(t, join(tmpdir(), 'no-such-personafy-folder'));
  const store = new LibraryStore(':memory:');
  const queue = new ResearchQueue(store, async () => ({ status: 'needs_analysis', result: {} }));
  const handoffRoot = await mkdtemp(join(tmpdir(), 'research-nodep-handoff-'));
  // The audit stand-in fails the way a missing Personafy folder would.
  const server = createApp({ store, queue, browserSession: session, handoffOptions: { root: handoffRoot, audit: async () => { throw Error('unable to open database file'); } } });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => { await server.maintenanceClose(); await new Promise(done => server.close(done)); store.close(); await rm(handoffRoot, { recursive: true, force: true }); });
  const state = await (await fetch(base + '/api/state')).json();
  assert.match(state.instagramBrowser.error, NAMES_THE_PROBLEM);
  const post = async (path, body) => {
    const response = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, 'x-research-token': state.csrf }, body: JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  };
  // A feature that does not need Personafy still works.
  const added = await post('/api/links', { links: 'https://www.instagram.com/p/Test123/' });
  assert.equal(added.status, 200);
  assert.equal(store.list().length, 1);
  for (const [path, body] of [['/api/instagram/connect', {}], ['/api/reference-handoff/send', { ids: ['Test123'] }], ['/api/posts/enrich', {}]]) {
    const result = await post(path, body);
    assert.equal(result.status, 400, path);
    assert.match(result.body.error, /Personafy capture file/, path);
  }
  assert.equal((await post('/api/reference-handoff/settings', { enabled: false })).status, 200, 'a refused send must not leave the hand-off stuck as running');
  const synced = await post('/api/saved-sync/now', {});
  assert.match(synced.body.message, /Personafy capture file/);
  // With the automatic hand-off on, the same clear reason is shown for both.
  await post('/api/saved-sync/settings', { enabled: true, frequency: 1 });
  await post('/api/reference-handoff/settings', { enabled: true });
  await post('/api/saved-sync/now', {});
  const after = await (await fetch(base + '/api/state')).json();
  assert.match(after.referenceHandoff.message, /Personafy capture file/);
  assert.match(after.savedSync.message, /Personafy capture file/);
});

test('a missing download helper is not mistaken for an Instagram security check', async t => {
  const missing = Object.assign(Error('Instagram features are off: the Personafy capture file "devtools-browser.ts" could not be loaded.'), { code: 'PERSONAFY_CAPTURE_UNAVAILABLE', dependencyMissing: true });
  const browser = { referenceMetadata: async () => { throw missing; } };
  await assert.rejects(acquireReference({ url: 'https://www.instagram.com/p/Test123/' }, { directory: tmpdir(), browser }), error => isDependencyError(error) && !error.safetyStop);
  const store = new LibraryStore(':memory:');
  const root = await mkdtemp(join(tmpdir(), 'research-nodep-reason-'));
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const handoff = new ReferenceHandoff({ store, browser, root, publicFetcher: undefined, audit: async () => ({ posts: [] }), wait: async () => {} });
  store.import([{ shortcode: 'Test123', url: 'https://www.instagram.com/p/Test123/', title: 'Post', collections: [] }]);
  await handoff.sendSelected(['Test123']);
  await handoff.finished;
  assert.equal(handoff.rows()[0].reason, missing.message);
});

test('with the files in their real place, the browser features initialise', { skip: !existsSync(REAL_DIR + 'browser-capture.ts') && 'the Personafy folder is not on this computer' }, async t => {
  const session = await missingSession(t, REAL_DIR);
  await session.requireCapture();
  const status = await session.status();
  assert.equal(status.error, undefined);
  assert.equal(status.available, true, 'Chrome or Edge is found through the Personafy helper');
  const { loadPersonafyModule } = await import('../src/personafy-capture.mjs');
  assert.equal(typeof (await loadPersonafyModule('public-fetch.ts', { dir: REAL_DIR })).publicFetch, 'function');
});

test('a video that failed for this reason is not described as private or removed', async () => {
  const { failedReason } = await import('../public/result-view.mjs');
  const text = failedReason({ status: 'failed', error: 'PERSONAFY_CAPTURE_UNAVAILABLE' });
  assert.match(text, /Personafy capture files could not be loaded/);
  assert.doesNotMatch(text, /private|removed/);
});
