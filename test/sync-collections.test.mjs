// Live sync (Sync now and auto-sync) must remember which Instagram collection each
// new post came from. These tests run the real saved-page reader and the real sync
// against a pretend Instagram, so no network or account is touched.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import { LibraryStore } from '../src/store.mjs';
import { SavedSync } from '../src/saved-sync.mjs';
import { readSavedPage } from '../src/saved-page.mjs';
import { nextBatch } from '../public/batch-preview.mjs';
import { collectionExcluded } from '../public/result-view.mjs';

const origin = 'https://www.instagram.com';
const post = code => origin + '/p/' + code + '/';

// "collections" is a list of { name, codes, text }, in the order Instagram shows them.
function pretendInstagram({ allPosts, collections }) {
  const visits = [];
  let path = '/';
  const anchor = (href, innerText = '') => ({ href, innerText, getAttribute: () => '' });
  const tiles = collections.map((c, i) => ({ ...c, path: `/owner/saved/c${i}/${1000 + i}/` }));
  const anchors = () => {
    if (path === '/') return [anchor(origin + '/owner/saved/')];
    if (path === '/owner/saved/') {
      return [
        anchor(origin + '/owner/saved/all-posts/', 'All posts'),
        anchor(origin + '/owner/saved/audio/', 'Audio'),
        ...tiles.map(t => anchor(origin + t.path, t.name + '\n12 posts')),
      ];
    }
    if (path === '/owner/saved/all-posts/') return allPosts.map(code => anchor(post(code)));
    return (tiles.find(t => t.path === path)?.codes || []).map(code => anchor(post(code)));
  };
  const cdp = {
    on: () => () => {},
    send: async (method, params = {}) => {
      if (method === 'Target.createTarget') return { targetId: 'target' };
      if (method === 'Target.attachToTarget') return { sessionId: 'session' };
      if (method === 'Page.navigate') { path = new URL(params.url).pathname; visits.push(path); return {}; }
      if (method === 'Runtime.evaluate') {
        const text = tiles.find(t => t.path === path)?.text || 'Saved';
        const value = vm.runInNewContext(params.expression, {
          location: { origin, pathname: path },
          document: { body: { innerText: text }, querySelector: () => null, querySelectorAll: anchors },
          window: { scrollBy() {} }, URL,
        });
        return { result: { value } };
      }
      return {};
    },
  };
  const browser = {
    collectSaved: options => readSavedPage({ ...options, browserPath: 'installed', profile: 'profile', wait: async () => {}, startBrowser: async () => ({ cdp, stop: async () => {} }) }),
  };
  return { browser, visits, tiles };
}

async function syncOnce(t, instagram, { known = ['Known'] } = {}) {
  const store = new LibraryStore(':memory:');
  t.after(() => store.close());
  store.import(known.map(code => ({ shortcode: code, url: post(code), collections: [] })));
  const sync = new SavedSync({ store, browser: instagram.browser });
  sync.configure({ enabled: true, frequency: 1 });
  const result = await sync.syncNow();
  return { store, sync, result };
}

const standard = () => pretendInstagram({
  allPosts: ['BoxNew', 'RefNew', 'LooseNew', 'Known', 'Older'],
  collections: [
    { name: 'Boxing', codes: ['BoxNew', 'OldBox1', 'OldBox2'] },
    { name: 'reference', codes: ['RefNew', 'OldRef1'] },
    { name: 'Pennywise', codes: ['BoxNew', 'OldPenny'] },
    { name: 'Recipes', codes: ['OldRecipe'] },
  ],
});

test('a synced post keeps the name of every collection it sits in', async t => {
  const { store, result } = await syncOnce(t, standard());
  assert.equal(result.newPosts, 3);
  assert.deepEqual(store.get('BoxNew').collections, ['Boxing', 'Pennywise']);
  assert.deepEqual(store.get('RefNew').collections, ['reference']);
  assert.deepEqual(store.get('LooseNew').collections, [], 'a post in no named collection stays Unassigned');
});

test('collection filters, exclusions and batch-by-collection see synced posts', async t => {
  const { store } = await syncOnce(t, standard());
  const videos = store.list();
  const excluded = store.excludedCollections();
  // Batch by collection (the same function the server and the dashboard preview use).
  assert.deepEqual(nextBatch(videos, { size: 25, collection: 'Boxing', excluded }).map(v => v.id), ['BoxNew']);
  // Exclusions: "reference" is excluded by default, so its post is never batched.
  assert.equal(collectionExcluded(store.get('RefNew'), excluded), true);
  assert.equal(store.isExcluded(store.get('RefNew')), true);
  assert.ok(!nextBatch(videos, { size: 25, excluded }).some(v => v.id === 'RefNew'));
  // A new exclusion applies to synced posts too.
  store.setCollectionExcluded('Boxing', true);
  assert.equal(store.isExcluded(store.get('BoxNew')), true);
});

test('sync still stops at the first known post, and each collection is read only as far as needed', async t => {
  const instagram = pretendInstagram({
    allPosts: ['Fresh', 'Known', 'Older'],
    // "Older" is below the stop point, and "Fresh" sits under an old post here.
    collections: [{ name: 'Boxing', codes: ['Older', 'Fresh'] }],
  });
  const { store } = await syncOnce(t, instagram);
  assert.equal(store.get('Older'), undefined, 'posts past the first known one are not imported');
  assert.deepEqual(store.get('Fresh').collections, [], 'reading stops at the first post that is not new');
});

test('with nothing new, no collection page is opened', async t => {
  const instagram = pretendInstagram({ allPosts: ['Known'], collections: [{ name: 'Boxing', codes: ['Known'] }] });
  const { result } = await syncOnce(t, instagram);
  assert.equal(result.newPosts, 0);
  assert.ok(!instagram.visits.includes(instagram.tiles[0].path));
});

test('sync still caps the posts read at thirty', async t => {
  const codes = Array.from({ length: 45 }, (_, i) => 'Many' + i);
  const { store, result } = await syncOnce(t, pretendInstagram({ allPosts: codes, collections: [{ name: 'Boxing', codes }] }), { known: [] });
  assert.equal(result.newPosts, 30);
  assert.equal(store.list().length, 30);
  assert.ok(store.list().every(v => v.collections[0] === 'Boxing'));
});

test('only the first twenty collections are opened, and the sync says so', async t => {
  const instagram = pretendInstagram({
    allPosts: ['Fresh', 'Known'],
    collections: Array.from({ length: 23 }, (_, i) => ({ name: 'Set ' + i, codes: ['Other' + i] })),
  });
  const { result, sync } = await syncOnce(t, instagram);
  assert.equal(instagram.visits.filter(p => /\/saved\/c\d+\//.test(p)).length, 20);
  assert.match(result.message, /3 collections were not checked/);
  assert.equal(sync.settings().enabled, true);
});

test('a security warning on a collection page turns auto-sync off and imports nothing', async t => {
  const instagram = pretendInstagram({
    allPosts: ['Fresh', 'Known'],
    collections: [{ name: 'Boxing', codes: ['Fresh'], text: 'Try again later' }, { name: 'Recipes', codes: ['Fresh'] }],
  });
  const { store, sync } = await syncOnce(t, instagram);
  assert.equal(sync.settings().enabled, false);
  assert.equal(store.get('Fresh'), undefined);
  assert.ok(!instagram.visits.includes(instagram.tiles[1].path), 'nothing more is opened after a warning');
});

test('the sync message says how many collections were checked, so a total miss is visible', async t => {
  const { result } = await syncOnce(t, standard());
  assert.equal(result.message, 'Found 3 new posts. No analysis started. Checked 4 collections; 2 of the new posts were in one.');
  const none = await syncOnce(t, pretendInstagram({ allPosts: ['Fresh', 'Known'], collections: [] }));
  assert.equal(none.result.message, 'Found 1 new posts. No analysis started. Checked 0 collections; 0 of the new posts were in one.');
});

// Codex audit, 20 Dec 2026 (finding 4): after a check reads its full thirty, the next one reads past known posts and gets the rest.
test('after a capped check, the next check gets the posts left over', async t => {
  const codes = Array.from({ length: 45 }, (_, i) => 'Many' + i);
  const instagram = pretendInstagram({ allPosts: codes, collections: [] });
  const { store, sync } = await syncOnce(t, instagram, { known: [] });
  assert.equal(store.list().length, 30);
  await sync.syncNow();
  assert.equal(store.list().length, 45, 'the 15 left over arrive on the next check');
});
