// The hand-off list must show each post as Sent, Failed or Incomplete, and let the
// owner hide the sent ones.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { handoffLabel, filterHandoffs, handoffFilterText } from '../public/handoff-view.mjs';

const items = [
  { code: 'Sent1', status: 'Done' },
  { code: 'Bad1', status: 'Failed', reason: 'x' },
  { code: 'Part1', status: 'Incomplete', reason: 'The saved copy is missing or no longer opens.' },
  { code: 'Wait1', status: 'Incomplete', reason: 'Waiting for its turn.' },
  { code: 'Now1', status: 'Incomplete', reason: 'The hand-off is being prepared.' },
];

test('each post gets a plain status word', () => {
  assert.deepEqual(items.map(item => handoffLabel(item, true)), ['Sent', 'Failed', 'Incomplete', 'Waiting', 'Sending now']);
  // With nothing running, a leftover "preparing" note is just an incomplete post.
  assert.equal(handoffLabel(items[4], false), 'Incomplete');
  assert.equal(handoffLabel(items[3], false), 'Incomplete');
});

test('sent posts are hidden by default and each filter shows the right posts', () => {
  const codes = filter => filterHandoffs(items, filter).map(item => item.code);
  assert.deepEqual(codes(undefined), ['Bad1', 'Part1', 'Wait1', 'Now1']);
  assert.deepEqual(codes('hide-sent'), ['Bad1', 'Part1', 'Wait1', 'Now1']);
  assert.deepEqual(codes('all'), ['Bad1', 'Part1', 'Wait1', 'Now1', 'Sent1'], 'sent posts go last');
  assert.deepEqual(codes('sent'), ['Sent1']);
  assert.deepEqual(codes('failed'), ['Bad1']);
  assert.deepEqual(codes('incomplete'), ['Part1', 'Wait1', 'Now1']);
});

test('the count line says how many are shown and hidden', () => {
  assert.equal(handoffFilterText(items, 'hide-sent'), 'Showing 4 of 5 posts. 1 sent post is hidden.');
  assert.equal(handoffFilterText(items, 'all'), 'Showing 5 of 5 posts.');
});

test('the dashboard has the filter, one list, and a stop button', async () => {
  const html = await readFile(new URL('../public/index.html', import.meta.url), 'utf8');
  for (const id of ['reference-handoff-filter', 'reference-handoff-list', 'reference-handoff-count', 'reference-handoff-stop', 'reference-handoff-retry-all']) assert.match(html, new RegExp('id="' + id + '"'), id);
  assert.match(html, /<option value="hide-sent" selected>/);
  assert.doesNotMatch(html, /id="personafy-sent"/, 'the separate sent list is folded into the one list');
});
