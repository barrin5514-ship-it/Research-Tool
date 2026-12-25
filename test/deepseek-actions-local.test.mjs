// 25 Dec 2026: started with local AI, the tool showed a price for paid actions and then failed, because only batches got the DeepSeek key.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryStore } from '../src/store.mjs';
import { ResearchQueue } from '../src/queue.mjs';
import { BatchController } from '../src/batches.mjs';
import { ProjectRechecks } from '../src/project-rechecks.mjs';
import { ProjectCombinations } from '../src/project-combinations.mjs';
import { createApp } from '../src/server.mjs';

async function app(t, { deepseekKey } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'local-actions-'));
  const store = new LibraryStore(':memory:');
  store.import([{ shortcode: 'Done1', url: 'https://www.instagram.com/p/Done1/', title: 'Done one', collections: ['Tech'] }, { shortcode: 'Wait1', url: 'https://www.instagram.com/p/Wait1/', title: 'Waiting one', collections: ['Tech'] }]);
  store.finish('Done1', { status: 'completed', result: { summary: 'A saved summary.', provenance: { provider: 'local' }, transcript: 'A synthetic tutorial with enough text to analyze. Plant tomatoes in warm soil after the last frost and water the roots thoroughly.', claims: [{ claim: 'Water is wet' }], recommendations: [] } });
  const ran = [];
  const queue = new ResearchQueue(store, async job => { ran.push(job.id); return { status: 'completed', result: { summary: 'Local answer', provenance: { provider: 'local' } } }; }, { minIntervalMs: 0 });
  const paid = [];
  const deepseekFetch = async url => { paid.push(url); throw Error('stand-in: nothing is sent'); };
  const batches = new BatchController({ store, queue, dataRoot: root, local: true, apiKey: deepseekKey });
  const server = createApp({ store, queue, batches, researchProvider: 'local', localAIEnabled: true, deepseekKey, deepseekFetch,
    rechecks: new ProjectRechecks({ store, apiKey: deepseekKey, fetcher: deepseekFetch }), combinations: new ProjectCombinations({ store, apiKey: deepseekKey, fetcher: deepseekFetch }) });
  await new Promise(done => server.listen(0, '127.0.0.1', done));
  t.after(async () => { await queue.stop(); await new Promise(done => server.close(done)); await batches.pendingWrite; store.close(); await rm(root, { recursive: true, force: true }); });
  const base = 'http://127.0.0.1:' + server.address().port;
  const { csrf } = await (await fetch(base + '/api/state')).json();
  const send = async (path, body = {}) => { const r = await fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json', origin: base, 'x-research-token': csrf }, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json()) }; };
  return { send, store, paid, ran };
}

test('without a DeepSeek key, every paid action says so before showing a price', async t => {
  const x = await app(t);
  const project = x.store.projects()[0].id;
  for (const [path, body] of [['/api/posts/analyze/preview', { id: 'Done1' }], ['/api/claims/preview', { id: 'Done1' }], ['/api/projects/recheck/preview', { id: project }], ['/api/projects/combine/preview', { id: project, videoIds: ['Done1'] }], ['/api/projects/apply/preview', { projectId: project, videoId: 'Done1' }], ['/api/balance', {}]]) {
    const answer = await x.send(path, body);
    assert.equal(answer.status, 400, path);
    assert.match(answer.error, /DeepSeek is off.*Research Online/, path);
  }
});

test('with a key, a saved result can be run again after its price is confirmed, and not before', async t => {
  const x = await app(t, { deepseekKey: 'fixture' });
  const preview = await x.send('/api/posts/analyze/preview', { id: 'Done1' });
  assert.ok(preview.estimatedUSD > 0);
  await x.send('/api/posts/analyze/confirm', { token: preview.token });
  assert.equal(x.paid.length, 0);
  await x.send('/api/posts/analyze/confirm', { token: preview.token, confirmed: true });
  assert.deepEqual(x.paid, ['https://api.deepseek.com/chat/completions']);
});

test('one waiting post can be run on the local AI for free', async t => {
  const x = await app(t);
  const preview = await x.send('/api/posts/run/preview', { id: 'Wait1' });
  assert.equal(preview.status, 200, preview.error);
  assert.equal(preview.estimatedUSD, 0);
  assert.match(preview.note, /local model/);
  const started = await x.send('/api/posts/run/confirm', { token: preview.token, confirmed: true });
  assert.equal(started.status, 200, started.error);
  for (let i = 0; i < 100 && !x.ran.length; i++) await new Promise(r => setTimeout(r, 10));
  assert.deepEqual(x.ran, ['Wait1']);
  assert.equal(x.paid.length, 0);
});
