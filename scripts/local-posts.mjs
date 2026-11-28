// Real Instagram post codes are private, so old one-off scripts read them from
// local-private/test-posts.json. Git ignores that folder, so it never reaches GitHub.
import { readFileSync } from 'node:fs';

const DEFAULT_FILE = new URL('../local-private/test-posts.json', import.meta.url);

// Returns the post code saved under a nickname, or stops with a plain explanation.
export function localPost(name, file = DEFAULT_FILE) {
  let posts;
  try { posts = JSON.parse(readFileSync(file, 'utf8')); }
  catch { throw new Error('local-private/test-posts.json is missing or unreadable. Add it with {"nickname": "post code"}.'); }
  const code = posts[name];
  // Only post-code characters are accepted, so a value can never turn into a file path.
  if (typeof code !== 'string' || !/^[A-Za-z0-9_-]{5,64}$/.test(code)) throw new Error(`local-private/test-posts.json has no usable post code called "${name}".`);
  return code;
}

export const postUrl = code => `https://www.instagram.com/p/${code}/`;
