// Reads the list of items Instagram itself gives for one post, from the data block
// inside the post page. This is the only source for how many items a post has, what
// kind each one is, and which files belong to it. Nothing is guessed: if the list is
// missing or does not add up, the answer is null and the post cannot be accepted.

// The name Instagram gives its answer about one post. Data outside it (suggested
// posts, "more from this account") is never read.
export const POST_ANSWER = 'xdt_api__v1__media__shortcode__web_info';
const MAX_ITEMS = 20;

// Downloads and cover previews share the same list of allowed Instagram media servers.
export function onInstagramMediaServer(address) {
  try {
    const url = new URL(address);
    return url.protocol === 'https:' && !url.username && !url.password && !url.port
      && /(^|\.)(cdninstagram\.com|fbcdn\.net)$/i.test(url.hostname);
  } catch { return false; }
}

// The biggest entry in a list of sizes. Entries without sizes keep their order.
const area = entry => (Number(entry?.width) || 0) * (Number(entry?.height) || 0);
const biggest = entries => [...entries].sort((a, b) => area(b) - area(a))[0]?.url ?? null;
const usable = entries => (Array.isArray(entries) ? entries : []).filter(entry => onInstagramMediaServer(entry?.url));

// The largest picture with the post's own shape. Instagram also lists square crops.
function pictureAddress(node) {
  const all = usable(node.image_versions2?.candidates);
  const shape = node.original_width / node.original_height;
  const sameShape = all.filter(entry => Math.abs(entry.width / entry.height - shape) <= shape * 0.02);
  return biggest(sameShape.length ? sameShape : all);
}

// One item of a post. Instagram uses media_type 1 for a picture and 2 for a video.
// Use the separate cover for thumbnails only. A handoff must still download the actual video.
function readItem(node, position) {
  if (node?.media_type === 1) return { position, kind: 'image', url: pictureAddress(node), hasAudio: false };
  if (node?.media_type === 2) return { position, kind: 'video', coverUrl: pictureAddress(node), url: biggest(usable(node.video_versions)), hasAudio: node.has_audio === true };
  return null;
}

// Turns Instagram's post entry into our item list. media_type 8 means a carousel,
// and then its stated count must equal the number of items it actually lists.
function readPost(post) {
  let nodes = [post];
  if (post.media_type === 8) {
    const children = post.carousel_media;
    const stated = post.carousel_media_count;
    if (!Array.isArray(children) || !Number.isInteger(stated) || stated !== children.length) return null;
    // A slideshow can hold a single picture (seen 25 Dec 2026).
    if (stated < 1 || stated > MAX_ITEMS) return null;
    nodes = children;
  }
  const items = nodes.map((node, index) => readItem(node, index + 1));
  if (items.some(item => !item)) return null;
  const postType = items.length > 1 ? 'carousel' : items[0].kind === 'video' ? 'video' : 'photo';
  return { code: post.code, postType, itemCount: items.length, items };
}

// "blocks" are the text of the page's JSON script tags; "code" is the post asked for.
export function postItemList(blocks, code) {
  const found = [];
  const look = node => {
    if (!node || typeof node !== 'object') return;
    for (const post of node[POST_ANSWER]?.items || []) if (post?.code === code) found.push(readPost(post));
    for (const value of Object.values(node)) look(value);
  };
  for (const block of blocks || []) {
    try { look(JSON.parse(block)); } catch { /* A block that is not readable JSON is skipped. */ }
  }
  if (!found.length || found.some(list => !list)) return null;
  // If the page described the post twice and the two disagree, trust neither.
  const shape = list => list.items.map(item => item.kind).join(',');
  return found.every(list => shape(list) === shape(found[0])) ? found[0] : null;
}
