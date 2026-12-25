// 25 Dec 2026: "Select all" then "Send" always failed above 25 posts, a pasted /username/reel/ link was refused,
// and new posts in the reference collection were hidden from the list used to send posts to Personafy.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { firstTurn, pickable } from '../public/handoff-view.mjs';
import { normalizePastedPostUrl } from '../src/importer.mjs';
import { LibraryStore } from '../src/store.mjs';
import { ReferenceHandoff } from '../src/reference-handoff.mjs';

test('more than 25 chosen posts are sent 25 at a time, and the rest stay chosen', () => {
  const ids = Array.from({ length: 60 }, (_, i) => 'P' + i);
  const turn = firstTurn(ids, 25);
  assert.equal(turn.now.length, 25);
  assert.deepEqual(turn.later, ids.slice(25));
  assert.match(turn.note, /35 more are still ticked/);
  assert.deepEqual(firstTurn(['A'], 25), { now: ['A'], later: [], note: '' });
});

test('a pasted link with the username in it is accepted, and other links still are not', () => {
  assert.deepEqual(normalizePastedPostUrl('https://www.instagram.com/some.one_1/reel/Code123/?igsh=x'), { url: 'https://www.instagram.com/p/Code123/', shortcode: 'Code123' });
  for (const bad of ['https://www.instagram.com/some.one/', 'https://www.instagram.com/reels/audio/12345/', 'https://www.instagram.com/a/b/reel/Code123/', 'https://www.instagram.com/user/tv/Code123/', 'https://example.com/user/reel/Code123/']) assert.throws(() => normalizePastedPostUrl(bad), /Instagram post link/);
});

test('waiting reference posts are listed first for sending; sent and long-handled ones are not', () => {
  const video = (id, collections = []) => ({ id, url: 'x', collections });
  const videos = [video('Plain'), video('SentRef', ['reference']), video('OldRef', ['reference']), video('NewRef', ['reference']), video('SentPlain')];
  assert.deepEqual(pickable(videos, { sent: new Set(['SentRef', 'SentPlain']), waiting: ['NewRef'] }).map(v => v.id), ['NewRef', 'Plain']);
});

test('the hand-off says which reference posts are waiting, leaving out ones from before it was switched on', async t => {
  const store = new LibraryStore(':memory:');
  const root = await mkdtemp(join(tmpdir(), 'waiting-'));
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const add = (code, collections) => store.import([{ shortcode: code, url: 'https://www.instagram.com/p/' + code + '/', title: code, collections }]);
  add('OldRef', ['reference']);
  const handoff = new ReferenceHandoff({ store, root, browser: {} });
  handoff.configure(true);
  handoff.configure(false);
  add('NewRef', [' Reference ']); add('Plain', ['Tech']);
  assert.deepEqual((await handoff.status()).waiting, ['NewRef']);
  handoff.save({ code: 'NewRef', url: 'https://www.instagram.com/p/NewRef/', status: 'Failed', files: [], manual: true });
  assert.deepEqual((await handoff.status()).waiting, []);
});
