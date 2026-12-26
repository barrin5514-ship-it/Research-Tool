import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryStore } from '../src/store.mjs';
import { BatchController } from '../src/batches.mjs';

test('batch estimate leaves out apply plans, which are made only on a click', async (t) => {
  const store = new LibraryStore(':memory:');
  const root = await mkdtemp(join(tmpdir(), 'batch-apply-'));
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  store.import(Array.from({ length: 3 }, (_, index) => ({ shortcode: `auto${index}`, url: `https://www.instagram.com/p/auto${index}/`, title: 'Waiting post', collections: ['Pennywise'] })));
  const queue = { running: false, active: new Set() };
  const batches = new BatchController({ store, queue, dataRoot: root, apiKey: 'test-key', fetcher: async () => { throw Error('No network in this test'); } });
  const preview = batches.prepareBatch({ size: 3, collection: ['All'] });
  assert.equal(preview.count, 3);
  assert.ok(preview.estimatedUSD > 0);
  assert.match(preview.note, /Apply plans are not included.*only when you press Apply this/);
});

