// Slowly fills missing captions and thumbnails from the signed-in Instagram browser.
// One post at a time, no AI provider, and it stops on the first warning.
import { mkdtemp, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { saveThumbnail, thumbnailName } from './thumbnails.mjs';
import { fetchShoppingImage } from './brave.mjs';

const run = promisify(execFile);
export const ENRICH_LIMITS = Object.freeze({ maxPosts: 20, delayMs: 20_000 });

// A nearly black JPEG is not a useful preview. YAVG comes from FFmpeg's signalstats.
async function isDarkThumbnail(file){
  try{
    const {stdout}=await run('ffmpeg',['-v','error','-i',file,'-vf','signalstats,metadata=print:file=-','-f','null','-']);
    const match=stdout.match(/YAVG=([\d.]+)/);
    return Boolean(match&&Number(match[1])<24);
  }catch{return false;}
}

// The visible caption, not Instagram's "12K likes ... on date" description.
export function captionText(value){
  // A counter line or browser error is not a caption. Use the creator if available.
  if(/^page not found\s*[•·|–-]\s*instagram$/i.test(String(value||'').trim())||
    /^[\d.,]+[kmb]? likes?, [\d.,]+[kmb]? comments? - [a-z0-9._]+ on [a-z]+ \d{1,2}, \d{4}$/i.test(String(value||'').trim()))return '';
  const caption=captionFirstLine(value);
  return /^[A-Za-z0-9._]+\s+on\s+[A-Z][a-z]+\s+\d{1,2},\s+\d{4}$/.test(caption)?'':caption;
}
export function usernameFromMeta(meta,value){
  if(meta?.username)return String(meta.username).replace(/^@/,'').slice(0,40);
  const text=String(value||''),match=text.match(/-\s*([A-Za-z0-9._]+)\s+on\s+/)||text.match(/^\s*([A-Za-z0-9._]+)\s+on\s+/);
  return match?.[1]||'';
}

export function captionFirstLine(value) {
  // Instagram's meta description starts with "9,337 likes, 215 comments - user on date:".
  // Strip that prefix so the title is the creator's first caption line.
  let text = String(value || '').replace(/^\s*[\d,.]+[KMB]?\s+likes?[^:]*:\s*/i, '');
  text = text.replace(/^.*?\bon\s+[A-Z][a-z]+\s+\d{1,2},\s+\d{4}:\s*/, '');
  text = text.replace(/^[\s"“]+/, '').replace(/["”]\s*\.?\s*$/, '').trim();
  const line = text.split(/\r?\n/).map((part) => part.trim()).find(Boolean) || '';
  return line.slice(0, 200);
}

// Reuse the size and brightness checks when a verification finds a cover.
export async function prepareJpeg(bytes, ffmpeg = 'ffmpeg') {
  const directory = await mkdtemp(join(tmpdir(), 'research-thumbnail-'));
  try {
    const input = join(directory, 'source');
    const output = join(directory, 'thumb.jpg');
    await writeFile(input, bytes, { flag: 'wx' });
    await run(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', input, '-frames:v', '1', '-vf', 'scale=512:512:force_original_aspect_ratio=decrease', '-q:v', '5', '-y', output]);
    // Keep the previous preview when Instagram shows a black video frame.
    if(await isDarkThumbnail(output))throw Error('The preview was too dark.');
    const jpeg = await readFile(output);
    if (jpeg.length > 128 * 1024) throw Error('The thumbnail is over the size limit.');
    return jpeg;
  } finally {
    await rm(directory, { recursive: true, force: true });
  }
}

async function needsMetadata(store, id, thumbnailRoot) {
  const video = store.get(id);
  if (!video || !video.url) return false;
  if (/^Instagram (?:video|post)$/i.test(String(video.title || '').trim())) return true;
  try {
    const file = join(thumbnailRoot, thumbnailName(id));
    await stat(file);
    return isDarkThumbnail(file);
  } catch {
    return true;
  }
}

export async function enrichPosts({
  store,
  browser,
  thumbnailRoot,
  ids = null,
  repair = false,
  limit = ENRICH_LIMITS.maxPosts,
  delayMs = ENRICH_LIMITS.delayMs,
  wait = (ms) => new Promise((done) => setTimeout(done, ms)),
  fetchImage = fetchShoppingImage,
  prepareThumbnail = prepareJpeg,
  onProgress = () => {},
} = {}) {
  if (!store || !browser) throw Error('Post enrichment is unavailable.');
  const source = (ids ? ids.map((id) => store.get(id)).filter(Boolean) : store.list())
    .filter((video) => video && !video.result?.extraction?.fixture && video.status !== 'running');
  // Failed, skipped and placeholder posts are the ones the owner cannot identify,
  // so give them the first slots in the slow batch.
  const priority = (video) => (/^Instagram (?:video|post)$/i.test(String(video.title || '').trim()) ? 2 : 0)
    + (['failed', 'skipped'].includes(video.status) ? 4 : 0);
  if(!ids)source.sort((a, b) => priority(b) - priority(a));
  const limitCount = Math.max(1, Math.min(ENRICH_LIMITS.maxPosts, limit));
  const candidates = [];
  if (repair) {
    // Honor the picker order. Repeat clicks continue through the visible list.
    const ordered=source;
    const cursor=store.setting('preview-next',null);
    const start=ordered.findIndex(v=>v.id===cursor);
    const offset=Math.max(0,start);
    candidates.push(...ordered.slice(offset,offset+limitCount));
    if(!candidates.length)store.setSetting('preview-next',null);
  } else {
    // A broken or private post must not take a slot in every batch forever.
    const next=store.setting('missing-next',null);
    const start=Math.max(0,source.findIndex(v=>v.id===next));
    const rotated=source.slice(start).concat(source.slice(0,start));
    for (const video of rotated) {
      if (candidates.length >= limitCount) break;
      if (await needsMetadata(store, video.id, thumbnailRoot)) candidates.push(video);
    }
  }
  let done = 0;
  let stopped = null;
  let gone = 0,failed=0;
  const order=source.map(v=>v.id);
  const advance=(video,index)=>{
    store.setSetting(repair?'preview-next':'missing-next',order[order.indexOf(video.id)+1]||null);
    onProgress({done:index+1,total:candidates.length,id:video.id});
  };
  for (let index = 0; index < candidates.length; index += 1) {
    const video = candidates[index];
    try {
      const meta = browser.postPreview ? await browser.postPreview(video.url) : await browser.referenceMetadata(video.url);
      const caption = captionText(meta?.caption || meta?.pageTitle);
      const username = usernameFromMeta(meta, meta?.caption || meta?.pageTitle);
      // Prefer the real caption. If there is truly none, use the account name rather
      // than letting a visual description become the title.
      const oldTitle=video.result?.title||video.title;
      const title = caption || (username ? 'Instagram post from @' + username :
        oldTitle && !/^Instagram (post|video)$/i.test(oldTitle) ? oldTitle : 'Instagram post '+video.id);
      let jpeg;
      if (meta.thumbnailBase64) {
        // The signed-in page gave us a screenshot, so no separate image request is needed.
        jpeg = await prepareThumbnail(Buffer.from(meta.thumbnailBase64, 'base64'));
      } else {
        const imageUrl = meta?.thumbnailUrl || (Array.isArray(meta.imageUrls) ? meta.imageUrls.find(Boolean) : null);
        if (!imageUrl) throw Error('Instagram did not show a thumbnail image for this post.');
        const image = await fetchImage(imageUrl);
        jpeg = await prepareThumbnail(image.bytes);
      }
      await saveThumbnail(thumbnailRoot, video.id, jpeg);
      store.updateVideoMetadata(video.id, { title, caption: meta.caption || video.result?.caption || caption });
      done += 1;
      advance(video,index);
    } catch (error) {
      // A busy browser affects the entire batch. Keep the cursor on this post for a retry.
      if(error.code==='BROWSER_BUSY'){
        stopped='The Research Agent browser is in use. Wait for the current job to finish or close the sign-in window, then retry.';
        break;
      }
      // An unreadable post does not prove deletion. Stop on login and setup errors.
      if (!error.safetyStop && !error.dependencyMissing && !/sign-in browser|browser.*closed|ENOENT/i.test(error.message) && (error?.code === 'POST_UNAVAILABLE' || repair || /thumbnail|preview/i.test(error.message))) {
        // Keep existing files on failure and let later posts finish.
        if(error.code==='POST_UNAVAILABLE'){store.setPostCheck(video.id,'review');gone++;}
        else failed++;
        advance(video,index);
        if (index < candidates.length - 1) await wait(delayMs);
        continue;
      }
      stopped = error.safetyStop
        ? 'Instagram needs a sign-in or security check. Reconnect the browser, then try again.'
        : String(error.message || 'The caption or thumbnail could not be read.').slice(0, 180);
      break;
    }
    if (index < candidates.length - 1) await wait(delayMs);
  }
  const message=candidates.length ? 'Updated '+done+' posts. Links to verify: '+gone+'. Unreadable previews: '+failed+'.' : 'No posts needed captions or thumbnails.';
  return {done,total:candidates.length,stopped,message:stopped||message};
}
