// Plain rules for the hand-off list: which status word each post gets, and which
// posts a filter shows. Kept apart from the page so it can be tested.

// "Sent" means the real files are in the hand-off folder. While a run is going,
// a queued post says "Waiting" and the one being worked on says "Sending now".
export function handoffLabel(item, running = false) {
  if (item.status === 'Done') return 'Sent';
  if (running && item.reason === 'The hand-off is being prepared.') return 'Sending now';
  if (running && item.reason === 'Waiting for its turn.') return 'Waiting';
  return item.status === 'Failed' ? 'Failed' : 'Incomplete';
}

// "hide-sent" is the normal view, so finished posts never look stuck in the list.
export function filterHandoffs(items = [], filter = 'hide-sent') {
  const keep = {
    all: () => true,
    sent: item => item.status === 'Done',
    failed: item => item.status === 'Failed',
    incomplete: item => item.status !== 'Done' && item.status !== 'Failed',
    'hide-sent': item => item.status !== 'Done',
  }[filter] || (item => item.status !== 'Done');
  // In the "all" view, posts that still need attention come first.
  return items.filter(keep).sort((a, b) => Number(a.status === 'Done') - Number(b.status === 'Done'));
}

export function handoffFilterText(items = [], filter = 'hide-sent') {
  const shown = filterHandoffs(items, filter).length;
  const hidden = filter === 'hide-sent' ? items.length - shown : 0;
  return `Showing ${shown} of ${items.length} posts.` + (hidden ? ` ${hidden} sent post${hidden === 1 ? ' is' : 's are'} hidden.` : '');
}

// The tool sends at most 25 posts at a time, slowly, to be gentle with Instagram. Extra choices stay ticked for the next press.
export const SEND_LIMIT = 25;
export function firstTurn(ids, limit = SEND_LIMIT) {
  const now = ids.slice(0, limit), later = ids.slice(limit);
  return { now, later, note: later.length ? ` ${later.length} more are still ticked. Press Send again when these finish.` : '' };
}

// The "Send older references" block: how many wait, and what one press does. The count is always shown before anything is sent.
export function olderView(older, { running = false, busy = false } = {}) {
  const count = older?.count || 0, now = Math.min(count, older?.perRun || 30), gap = older?.gapSeconds || 20;
  const posts = n => n + ' older reference post' + (n === 1 ? '' : 's');
  return {
    text: !count ? 'No older reference posts are waiting.' : posts(count) + (count === 1 ? ' is' : ' are') + ' waiting to be sent.' + (older.failedBefore ? ' ' + older.failedBefore + ' of them failed before and go last.' : ''),
    confirm: 'Send ' + now + ' of ' + posts(count) + ' now, one at a time, ' + gap + ' seconds apart? It takes at least ' + Math.max(1, Math.ceil((now - 1) * gap / 60)) + ' minutes. No AI calls. Press Stop sending at any time; the next press carries on.',
    disabled: !count || running || busy,
  };
}

// Posts that can be picked for Personafy: reference posts still waiting come first, then everything else.
// Reference posts already sent, or handled before the hand-off was switched on, are left out.
export function pickable(videos, { sent, waiting = [] }) {
  const ready = new Set(waiting), isReference = video => (video.collections || []).some(name => String(name).trim().toLowerCase() === 'reference');
  const open = videos.filter(video => video.url && !video.sentTo && !sent.has(video.id));
  // Put photo suggestions first among the optional posts. Sending still needs a click.
  const optional=open.filter(video => !ready.has(video.id) && !isReference(video));
  optional.sort((a,b)=>Number(Boolean(b.result?.extraction?.photoOnly))-Number(Boolean(a.result?.extraction?.photoOnly)));
  return [...open.filter(video => ready.has(video.id)), ...optional];
}
