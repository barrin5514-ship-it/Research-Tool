// Spec reference-pose-picker CAP-2 (owner, 20 Dec 2026): the hand-off list and its index.json show the newest post first.
// "Newest" means the date Instagram says it was posted; when that is missing, the date it was saved; then the post code, so the order never jumps.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryStore } from '../src/store.mjs';
import { ReferenceHandoff, newestFirst } from '../src/reference-handoff.mjs';

const rows = [
  { code: 'Old', postedAt: '2023-01-01T00:00:00Z', savedAt: '2026-12-01T00:00:00Z' },
  { code: 'New', postedAt: '2026-11-30T00:00:00Z', savedAt: '2026-12-01T00:00:00Z' },
  { code: 'SavedOnly', postedAt: null, savedAt: '2025-06-01T00:00:00Z' },
  { code: 'NoDate', postedAt: null, savedAt: null },
  { code: 'Bad', postedAt: 'not a date', savedAt: null },
];

test('newestFirst orders by posted date, then saved date, then code; undated last', () => {
  assert.deepEqual([...rows].sort(newestFirst).map((r) => r.code), ['New', 'SavedOnly', 'Old', 'Bad', 'NoDate']);
});

test('index.json and the on-screen list are newest first', async (t) => {
  const dir = await mkdtemp(join(tmpdir(), 'research-handoff-test-'));
  const store = new LibraryStore(':memory:');
  t.after(async () => { store.close(); await rm(dir, { recursive: true, force: true }); });
  const h = new ReferenceHandoff({ store, root: join(dir, 'handoff'), audit: async () => ({ posts: [] }) });
  // Saved in code order on purpose, so a code-sorted list would come out wrong.
  for (const r of rows) h.save({ ...r, url: 'https://www.instagram.com/p/' + r.code + '/', status: 'Failed', files: [] });
  await h.index();
  const index = JSON.parse(await readFile(join(dir, 'handoff', 'index.json'), 'utf8'));
  assert.deepEqual(index.posts.map((p) => p.postCode), ['New', 'SavedOnly', 'Old', 'Bad', 'NoDate']);
  const state = await h.status();
  assert.deepEqual(state.items.map((r) => r.code), ['New', 'SavedOnly', 'Old', 'Bad', 'NoDate']);
});
