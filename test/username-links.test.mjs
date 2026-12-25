// 25 Dec 2026: Instagram began writing collection links as /username/reel/CODE/ instead of /reel/CODE/.
// The tool threw every one away, so the reference collection looked empty and nothing new was ever found.
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { LibraryStore } from '../src/store.mjs';
import { SavedSync, collectSaved } from '../src/saved-sync.mjs';
import { ReferenceHandoff } from '../src/reference-handoff.mjs';

const site = 'https://www.instagram.com';
// Reads one pretend Saved page that shows these links.
const read = (links, options = {}) => collectSaved({
  known: () => false, snapshot: async () => ({ savedPage: true, links }), scroll: async () => {}, wait: async () => {}, ...options,
});

test('saved links that carry the username are read, and saved in the plain form the later steps accept', async () => {
  const result = await read([
    site + '/some.user_1/reel/ReelCode1/', site + '/someone/p/PostCode1/', site + '/reel/Plain1/',
  ]);
  assert.deepEqual(result.items.map(i => i.shortcode), ['ReelCode1', 'PostCode1', 'Plain1']);
  // The post reader refuses addresses with a username in them, so the username must not be kept.
  assert.deepEqual(result.items.map(i => i.originalUrl), [site + '/reel/ReelCode1/', site + '/p/PostCode1/', site + '/reel/Plain1/']);
});

test('the same post in both link styles counts once, and a known post still stops the reading', async () => {
  const result = await read([site + '/a/reel/New1/', site + '/reel/New1/', site + '/b/reel/Have1/', site + '/c/reel/Older1/'], { known: id => id === 'Have1' });
  assert.deepEqual(result.items.map(i => i.shortcode), ['New1']);
  assert.equal(result.stoppedAtKnown, true);
});

test('menu, audio, profile and other-site links are still ignored', async () => {
  const result = await read([
    site + '/reels/', site + '/owner/reels/', site + '/reels/audio/30136717202626313/', site + '/a/b/reel/Deep1/',
    'https://example.com/user/reel/Other1/', site + '/user/tv/Tv1/',
  ]);
  assert.equal(result.items.length, 0);
});

test('a page full of post links the tool cannot read is reported, not called "nothing new"', async t => {
  const store = new LibraryStore(':memory:');
  t.after(() => store.close());
  const strange = [site + '/x/y/reel/Odd1/', site + '/x/y/reel/Odd2/'];
  const result = await read(strange);
  assert.equal(result.unreadable, 2);
  const sync = new SavedSync({ store, browser: { collectSaved: async () => result } });
  await sync.tick({ manual: true });
  assert.match(sync.settings().message, /2 post links .*could not (?:be )?read/i);
  // Real posts on the page mean the reader works, so no warning.
  assert.equal((await read([...strange, site + '/reel/Good1/'])).unreadable, 0);
});

test('the reference hand-off also says when it could not read the links', async t => {
  const store = new LibraryStore(':memory:');
  const root = await mkdtemp(join(tmpdir(), 'handoff-links-'));
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const handoff = new ReferenceHandoff({
    store, root, wait: async () => {}, audit: async () => ({ posts: [], checkedAt: '2026-12-25T00:00:00Z' }),
    browser: { collectSaved: async () => ({ items: [], unreadable: 12 }) }, acquire: async () => { throw Error('nothing to fetch'); },
  });
  handoff.configure(true);
  await handoff.sync();
  assert.match(handoff.settings().message, /12 post links .*could not (?:be )?read/i);
});

test('a Saved page that did not load is not blamed on the hand-off folder', async t => {
  const store = new LibraryStore(':memory:');
  const root = await mkdtemp(join(tmpdir(), 'handoff-links-'));
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const handoff = new ReferenceHandoff({
    store, root, wait: async () => {}, audit: async () => ({ posts: [], checkedAt: '2026-12-25T00:00:00Z' }),
    browser: { collectSaved: async () => { throw Error('Signed-in Saved page link was not found.'); } },
  });
  handoff.configure(true);
  await handoff.sync();
  assert.doesNotMatch(handoff.settings().message, /folder is unavailable/);
  assert.match(handoff.settings().message, /Saved page/);
});

// 25 Dec 2026: a check ran out of scrolls after 21 posts, did not say so, and the next check stopped at the first of those 21: "0 new posts".
test('a check that runs out of scrolls remembers there is more, and the next one reads on', async t => {
  const store = new LibraryStore(':memory:');
  t.after(() => store.close());
  store.import([{ shortcode: 'OldKnown', url: site + '/p/OldKnown/', title: 'x', collections: [] }]);
  // Each scroll shows only two more posts, so twelve looks reach 24 of the 40 new ones.
  const all = [...Array.from({ length: 40 }, (_, i) => site + '/p/Slow' + String(i).padStart(2, '0') + '/'), site + '/p/OldKnown/', site + '/p/Before/'];
  const browser = { collectSaved: options => { let shown = 2; return collectSaved({ ...options, snapshot: async () => ({ savedPage: true, links: all.slice(0, shown) }), scroll: async () => { shown += 2; }, wait: async () => {} }); } };
  const sync = new SavedSync({ store, browser });
  await sync.tick({ manual: true });
  assert.equal(sync.settings().newPosts, 24);
  assert.equal(sync.settings().more, true);
  await sync.tick({ manual: true });
  assert.equal(sync.settings().newPosts, 16);
  assert.equal(sync.settings().more, false);
  assert.equal(store.get('Before'), undefined, 'it still stops at a post known before');
});

test('the hand-off reads past posts it already sent and finds the unsent ones behind them', async t => {
  const store = new LibraryStore(':memory:');
  const root = await mkdtemp(join(tmpdir(), 'handoff-links-'));
  t.after(async () => { store.close(); await rm(root, { recursive: true, force: true }); });
  const codes = [...Array.from({ length: 21 }, (_, i) => 'Sent' + String(i).padStart(2, '0')), 'Gap1', 'Gap2', 'OldBase', 'BehindBase'];
  store.import([{ shortcode: 'OldBase', url: site + '/p/OldBase/', title: 'x', collections: ['reference'] }]);
  const tried = [];
  const handoff = new ReferenceHandoff({
    // One sent post is already in Personafy too; that must not stop the reading either.
    store, root, wait: async () => {}, audit: async () => ({ posts: [{ code: 'Sent00', good: true }], checkedAt: '2026-12-25T00:00:00Z' }),
    browser: { collectSaved: options => collectSaved({ ...options, snapshot: async () => ({ savedPage: true, links: codes.map(c => site + '/who/reel/' + c + '/') }), scroll: async () => {}, wait: async () => {} }) },
    acquire: async job => { tried.push([job.code, job.url]); throw Error('stand-in'); },
  });
  handoff.good = async row => row.status === 'Done';
  handoff.configure(true);
  for (const code of codes.slice(0, 21)) handoff.save({ code, url: site + '/p/' + code + '/', status: 'Done', complete: true, manual: true, automaticRetryUsed: true, attempts: 1, files: [] });
  await handoff.sync();
  assert.deepEqual(tried, [['Gap1', site + '/reel/Gap1/'], ['Gap2', site + '/reel/Gap2/']]);
});

test('reading past sent posts can go deeper than twelve looks, but is still bounded', async () => {
  let shown = 12, looks = 0;
  const all = Array.from({ length: 900 }, (_, i) => site + '/p/Deep' + String(i).padStart(3, '0') + '/');
  const options = { snapshot: async () => { looks++; return { savedPage: true, links: all.slice(0, shown) }; }, scroll: async () => { shown += 12; }, wait: async () => {}, known: () => false };
  const found = await collectSaved({ ...options, skip: code => Number(code.slice(4)) < 200 });
  assert.equal(found.items[0].shortcode, 'Deep200');
  assert.equal(found.items.length, 30);
  shown = 12; looks = 0;
  const none = await collectSaved({ ...options, skip: () => true });
  assert.equal(none.items.length, 0);
  assert.ok(looks <= 60, 'at most thirty pages, two looks each');
});

test('a check that runs out of looks and finds nothing new does not repeat for ever', async t => {
  const store = new LibraryStore(':memory:');
  t.after(() => store.close());
  store.setSetting('saved-sync', { enabled: false, frequency: 1, more: true });
  const sync = new SavedSync({ store, browser: { collectSaved: async () => ({ items: [], inspected: 360, stoppedAtKnown: false, cut: true }) } });
  await sync.tick({ manual: true });
  assert.equal(sync.settings().more, false);
});
