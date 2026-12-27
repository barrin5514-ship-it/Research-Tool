import {saveThumbnail,readThumbnail,thumbnailName} from './thumbnails.mjs';
import {captionText,usernameFromMeta} from './post-enrichment.mjs';
import { spawn } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { constants } from 'node:fs';
import { copyFile, lstat, mkdir, mkdtemp, open, readFile, readdir, realpath, rename, rm, stat, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';
// Checked loader for the capture files borrowed from the Personafy folder.
import {loadPersonafyModule} from './personafy-capture.mjs';
import {SLIDES_FILE,readSlides,saveSlides,spread} from './slideshow.mjs';
import {LOCAL_VIDEO_FRAMES} from './local-video.mjs';
import {normalizeAnswers,normalizeRecipe} from '../public/answer-format.mjs';

const WORKSPACE = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const MAX_BYTES = 80 * 1024 * 1024;
const MAX_SECONDS = 180;
const MAX_FRAMES = 6;
const ATTEMPT_MS = 360_000;
// Extra time when Gemini watches the video: it may wait for its turn and for Google's per-minute limit.
const WATCH_MS = 900_000;
const RESERVED = new Set(['.git', '.agents', '.codex', '.aws']);
const OWNER_TAG = 'research-agent-video-attempt-v1';
const OWNER_FILE = '.research-agent-owner.json';
const PAGE_FILE = 'post-page.json';

export class ProcessingError extends Error {
  constructor(code, message, { retryable = false, retryAfterMs, cause, stopBatch = false } = {}) {
    super(message, { cause });
    this.name = 'ProcessingError';
    this.code = code;
    this.retryable = retryable;
    // Asks the queue to put this post back and stop the batch.
    this.stopBatch = stopBatch;
    if (Number.isFinite(retryAfterMs)) this.retryAfterMs = retryAfterMs;
  }
}

function fail(code, message, options) {
  throw new ProcessingError(code, message, options);
}

function contained(root, candidate) {
  const relative = path.relative(root, candidate);
  return relative !== '' && !relative.startsWith(`..${path.sep}`) && relative !== '..' && !path.isAbsolute(relative);
}

/** Refuse symlinks/junctions before creating or removing any scratch directory. */
async function safeWorkspacePath(candidate, { directory = true, create = false } = {}) {
  if (typeof candidate !== 'string' || !path.isAbsolute(candidate)) {
    fail('UNSAFE_PATH', 'Use an absolute workspace path for scratch and fixture files.');
  }
  const resolved = path.resolve(candidate);
  if (!contained(WORKSPACE, resolved)) fail('UNSAFE_PATH', 'The path must be inside this project workspace.');
  const segments = path.relative(WORKSPACE, resolved).split(path.sep);
  if (segments.some((segment) => RESERVED.has(segment.toLowerCase()))) {
    fail('UNSAFE_PATH', 'Scratch and fixture paths cannot enter project configuration directories.');
  }
  let current = WORKSPACE;
  for (let index = 0; index < segments.length; index += 1) {
    current = path.join(current, segments[index]);
    let entry;
    try { entry = await lstat(current); } catch (error) {
      if (error.code !== 'ENOENT') throw error;
      if (!create) throw error;
      await mkdir(current).catch((mkdirError) => { if (mkdirError.code !== 'EEXIST') throw mkdirError; });
      entry = await lstat(current);
    }
    if (entry.isSymbolicLink()) fail('UNSAFE_PATH', 'Symbolic links and junctions are not allowed in media paths.');
    if ((index < segments.length - 1 || directory) && !entry.isDirectory()) {
      fail('UNSAFE_PATH', 'A media directory path is not a directory.');
    }
  }
  const actualRoot = await realpath(WORKSPACE);
  const actualPath = await realpath(resolved);
  if (!contained(actualRoot, actualPath)) fail('UNSAFE_PATH', 'The resolved path escapes the project workspace.');
  return resolved;
}

async function readOwner(directory) {
  try {
    const markerPath = path.join(directory, OWNER_FILE);
    const marker = await lstat(markerPath);
    if (!marker.isFile() || marker.isSymbolicLink() || marker.size > 1024) return null;
    const owner = JSON.parse(await readFile(markerPath, 'utf8'));
    if (owner.tag !== OWNER_TAG || !Number.isInteger(owner.pid) || owner.pid <= 0
        || typeof owner.token !== 'string' || !/^[0-9a-f-]{36}$/.test(owner.token)) return null;
    return owner;
  } catch { return null; }
}

function ownerIsGone(pid) {
  try { process.kill(pid, 0); return false; }
  catch (error) { return error.code === 'ESRCH'; }
}

/** Startup reaper: only this library's marked attempts with confirmed dead PIDs. */
export async function cleanupStaleAttempts(scratchRoot) {
  const root = await safeWorkspacePath(scratchRoot, { create: true });
  let removed = 0;
  for (const entry of await readdir(root, { withFileTypes: true })) {
    if (!entry.isDirectory() || entry.isSymbolicLink() || !/^video-attempt-[A-Za-z0-9_-]+$/.test(entry.name)) continue;
    const directory = path.join(root, entry.name);
    try { await safeWorkspacePath(directory); } catch { continue; }
    const owner = await readOwner(directory);
    if (!owner || !ownerIsGone(owner.pid)) continue;
    // Recheck identity immediately before removal; a malformed/replaced marker
    // or a reused live PID is a reason to keep the directory, never guess.
    await safeWorkspacePath(root);
    try { await safeWorkspacePath(directory); } catch { continue; }
    const currentOwner = await readOwner(directory);
    if (!currentOwner || currentOwner.token !== owner.token || currentOwner.pid !== owner.pid || !ownerIsGone(owner.pid)) continue;
    await rm(directory, { recursive: true, force: true });
    removed += 1;
  }
  return { removed };
}

function interruption(signal) {
  if (signal?.aborted) {
    const timedOut = signal.reason?.name === 'TimeoutError';
    fail(timedOut ? 'TIMEOUT' : 'CANCELLED', timedOut ? 'Media processing timed out.' : 'Media processing was cancelled.', { retryable: timedOut });
  }
}

function signals(parent, milliseconds) {
  return AbortSignal.any([...(parent ? [parent] : []), AbortSignal.timeout(milliseconds)]);
}

async function abortable(promise, signal) {
  interruption(signal);
  let listener;
  const cancelled = new Promise((_, reject) => {
    listener = () => { try { interruption(signal); } catch (error) { reject(error); } };
    signal.addEventListener('abort', listener, { once: true });
  });
  try { return await Promise.race([promise, cancelled]); }
  finally { signal.removeEventListener('abort', listener); }
}

function retryDelay(value) {
  if (!value) return undefined;
  const seconds = Number(value);
  const milliseconds = Number.isFinite(seconds) ? seconds * 1000 : Date.parse(value) - Date.now();
  return Number.isFinite(milliseconds) ? Math.min(1_800_000, Math.max(0, milliseconds)) : undefined;
}

function cobaltBase(value) {
  let url;
  try { url = new URL(value); } catch { fail('COBALT_CONFIG', 'The Cobalt address is invalid.'); }
  if (url.protocol !== 'http:' || !['127.0.0.1', '[::1]', 'localhost'].includes(url.hostname)
      || url.username || url.password || url.search || url.hash || url.pathname !== '/') {
    fail('COBALT_CONFIG', 'Cobalt must use an HTTP loopback origin with no credentials or extra path.');
  }
  return url;
}

function instagramUrl(value) {
  let url;
  try { url = new URL(value); } catch { fail('INVALID_SOURCE', 'An Instagram post or reel URL is required.'); }
  if (url.protocol !== 'https:' || !['instagram.com', 'www.instagram.com'].includes(url.hostname)
      || url.port || url.username || url.password || !/^\/(?:reel|reels|p|tv)\/[A-Za-z0-9_-]+\/?$/.test(url.pathname)) {
    fail('INVALID_SOURCE', 'Only individual HTTPS Instagram post and reel URLs are accepted.');
  }
  return `https://www.instagram.com${url.pathname}`;
}

async function checkedFetch(fetcher, url, options, signal, allowApiError = false) {
  interruption(signal);
  try {
    const response = await abortable(fetcher(url, { ...options, redirect: 'manual', signal }), signal);
    interruption(signal);
    if (response.redirected || (response.status >= 300 && response.status < 400)) {
      await response.body?.cancel().catch(() => {});
      fail('REDIRECT_REFUSED', 'The local media service returned a redirect; it was not followed.');
    }
    if (!response.ok && !(allowApiError && response.status!==429)) {
      await response.body?.cancel().catch(() => {});
      fail('COBALT_HTTP', `The local media service returned HTTP ${response.status}.`, {
        retryable: response.status === 408 || response.status === 429 || response.status >= 500,
        retryAfterMs: retryDelay(response.headers.get('retry-after')),
      });
    }
    return response;
  } catch (error) {
    if (error instanceof ProcessingError) throw error;
    interruption(signal);
    fail('COBALT_UNAVAILABLE', 'The local media service could not be reached.', { retryable: true, cause: error });
  }
}

async function readBounded(response, limit, signal, onChunk) {
  const lengthHeader = response.headers.get('content-length');
  if (lengthHeader !== null && Number(lengthHeader) > limit) {
    await response.body?.cancel().catch(() => {});
    fail('SIZE_LIMIT', 'The media response exceeds its permitted size.');
  }
  if (!response.body) fail('EMPTY_RESPONSE', 'The media service returned no response body.');
  const reader = response.body.getReader();
  let bytes = 0;
  try {
    while (true) {
      interruption(signal);
      const { done, value } = await abortable(reader.read(), signal);
      interruption(signal);
      if (done) break;
      bytes += value.byteLength;
      if (bytes > limit) fail('SIZE_LIMIT', 'The media response exceeds its permitted size.');
      await onChunk(value);
    }
  } finally {
    void reader.cancel().catch(() => {});
    reader.releaseLock();
  }
  if (!bytes) fail('EMPTY_RESPONSE', 'The media service returned an empty response.');
  return bytes;
}

async function download(job, destination, options, signal) {
  const base = cobaltBase(options.cobaltUrl);
  const url = instagramUrl(job.url ?? job.sourceUrl);
  const apiSignal = signals(signal, 90_000);
  const response = await checkedFetch(options.fetcher, base.href, {
    method: 'POST',
    headers: { 'content-type': 'application/json', accept: 'application/json' },
    body: JSON.stringify({ url, downloadMode:'auto',videoQuality:'1080',filenameStyle:'basic',alwaysProxy:false }),
  }, apiSignal,true);
  const chunks = [];
  await readBounded(response, 64 * 1024, apiSignal, (chunk) => { chunks.push(chunk); });
  let payload;
  try { payload = JSON.parse(Buffer.concat(chunks).toString('utf8')); } catch {
    fail('COBALT_RESPONSE', 'The local media service returned invalid JSON.');
  }
  if (payload.status === 'picker') return { skipped: 'This post contains multiple media items; select an individual video for this POC.' };
  if (payload.status === 'error') {
    const code = String(payload.error?.code ?? 'unknown');
    fail('COBALT_REJECTED', `Cobalt could not retrieve this post (${code.replace(/[^a-zA-Z0-9_.-]/g, '').slice(0, 100)}).`, {
      retryable: /rate|timeout|connect|temporar|fetch/i.test(code),
      retryAfterMs: /rate/i.test(code) ? 30_000 : undefined,
    });
  }
  if (payload.status === 'redirect' && typeof payload.url === 'string') {
    // Reuse Personafy's existing DNS-pinned, public-HTTPS fetcher read-only.
    // It sends no cookies/auth and revalidates every redirect/DNS connection.
    // If those files are unavailable, this fails with a plain explanation.
    const publicFetch=options.publicFetcher || (await loadPersonafyModule('public-fetch.ts')).publicFetch;
    const remote=new URL(payload.url);
    if(remote.protocol!=='https:'||remote.username||remote.password||(remote.port&&remote.port!=='443'))fail('UNSAFE_TUNNEL','Cobalt returned an unsafe public-media address.');
    const media=await publicFetch(remote.href,{maxBytes:MAX_BYTES,timeoutMs:120_000,headers:{accept:'*/*'},inspect(info){if(info.contentType&&!info.contentType.startsWith('video/')&&info.contentType!=='application/octet-stream')fail('NOT_VIDEO','Cobalt did not return video media.');}});
    if(media.status<200||media.status>=300)fail('COBALT_HTTP','The public video server refused the download.');
    if(!media.bytes.length||media.bytes.length>MAX_BYTES)fail('SIZE_LIMIT','The public media size is invalid.');
    interruption(signal);
    await writeFile(destination,media.bytes,{flag:'wx'});
    return {bytes:media.bytes.length};
  }
  if (payload.status !== 'tunnel' || typeof payload.url !== 'string') {
    fail('TUNNEL_REQUIRED', 'Cobalt did not provide a proxied local video tunnel.');
  }
  let tunnel;
  try { tunnel = new URL(payload.url); } catch { fail('TUNNEL_REQUIRED', 'Cobalt returned an invalid tunnel URL.'); }
  if (tunnel.origin !== base.origin || tunnel.username || tunnel.password || tunnel.hash || !/^\/tunnel(?:\/|$)/.test(tunnel.pathname)) {
    fail('UNSAFE_TUNNEL', 'The download tunnel must remain on the configured local Cobalt origin.');
  }
  const mediaSignal = signals(signal, 120_000);
  const media = await checkedFetch(options.fetcher, tunnel.href, { method: 'GET',headers:{accept:'*/*'} }, mediaSignal);
  const contentType = media.headers.get('content-type')?.split(';')[0].trim().toLowerCase();
  if (contentType && !contentType.startsWith('video/') && contentType !== 'application/octet-stream') {
    await media.body?.cancel().catch(() => {});
    fail('NOT_VIDEO', 'The download tunnel did not return a video payload.');
  }
  const file = await open(destination, 'wx');
  try {
    const bytes = await readBounded(media, MAX_BYTES, mediaSignal, async (chunk) => {
      let offset = 0;
      while (offset < chunk.byteLength) {
        const { bytesWritten } = await file.write(chunk, offset, chunk.byteLength - offset);
        if (!bytesWritten) fail('WRITE_FAILED', 'The temporary video could not be written.');
        offset += bytesWritten;
      }
    });
    return { bytes };
  } finally { await file.close(); }
}

async function command(binary, args, signal, timeoutMs = 25_000, maxOutput = 128 * 1024) {
  const commandSignal = signals(signal, timeoutMs);
  interruption(commandSignal);
  return new Promise((resolve, reject) => {
    let child;
    let stdout = '';
    let stderr = '';
    let tooLarge = false;
    try {
      child = spawn(binary, args, { windowsHide: true, shell: false, stdio: ['ignore', 'pipe', 'pipe'], signal: commandSignal });
    } catch (error) { reject(error); return; }
    for (const [stream, isOutput] of [[child.stdout, true], [child.stderr, false]]) {
      stream.on('data', (chunk) => {
        if (isOutput) stdout += chunk.toString();
        else stderr += chunk.toString();
        if (stdout.length + stderr.length > maxOutput) { tooLarge = true; child.kill(); }
      });
    }
    let spawnError;
    child.on('error', (error) => { spawnError = error; });
    child.on('close', (code) => {
      if (commandSignal.aborted) {
        try { interruption(commandSignal); } catch (error) { reject(error); }
      } else if (tooLarge) reject(new ProcessingError('PROCESS_OUTPUT_LIMIT', 'Media tooling exceeded its output limit.'));
      else if (spawnError) reject(new ProcessingError('MEDIA_TOOL_UNAVAILABLE', 'The configured local media tool could not start.', { cause: spawnError }));
      else if (code !== 0) reject(new ProcessingError('INVALID_MEDIA', 'The local media tool could not decode this file.'));
      else resolve(stdout);
    });
  });
}

function baseResult(job, fixture) {
  return {
    title: fixture ? `TEST FIXTURE: ${job.title || 'synthetic clip'}` : (job.title || 'Instagram video'),
    transcript: null,
    visualFindings: [],
    summary: null,
    claims: [],
    recommendations: [],
    verification: 'NOT VERIFIED',
    extraction: {
      mode: fixture ? 'fixture' : 'cobalt', fixture, framesExtracted: 0, audioExtracted: false,
      transcriptionStatus: 'unavailable', visionStatus: 'not_analyzed', analysisStatus: 'required',
      warnings: fixture ? ['TEST FIXTURE only. This does not verify Instagram access, transcription, or AI analysis.'] : [],
    },
  };
}

/**
 * Bounded local extraction. The optional analyzer receives temporary evidence
 * before cleanup; the returned document never includes temporary media paths.
 */
// Total bytes in an owned media folder, used for the "disk space freed" report.
async function directoryBytes(directory) {
  let total = 0;
  let entries;
  try { entries = await readdir(directory, { withFileTypes: true }); } catch { return 0; }
  for (const entry of entries) {
    const target = path.join(directory, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) total += await directoryBytes(target);
    else if (entry.isFile()) total += (await stat(target).catch(() => ({ size: 0 }))).size;
  }
  return total;
}

// WebM files start with these four bytes, whatever the file is called.
async function isWebm(file) {
  const handle = await open(file, 'r');
  try { return (await handle.read(Buffer.alloc(4), 0, 4, 0)).buffer.toString('hex') === '1a45dfa3'; } finally { await handle.close(); }
}

export async function processVideo(job, {
  scratchRoot,
  thumbnailRoot,
  cobaltUrl = 'http://127.0.0.1:9100',
  ffmpeg = 'ffmpeg',
  ffprobe = 'ffprobe',
  signal,
  fetcher = fetch,
  publicFetcher,
  fixturePath,
  analyze,
  watchVideo,
  // The backup for Gemini: a vision model on this computer that writes the same kind of description.
  describeVideo,
  // Downloads every picture and video of a slideshow or photo post.
  acquirePost,
  extract,
  nativeExtract,
  acquireFallback,
  readMetadata,
  // Preparing keeps the checked input for a later, separately approved run.
  prepareOnly=false,
  summaryTurn,
  ready=false,
  acquired=()=>{},
  // The pause between Instagram requests, the single analysis place, and how long this post waited to start. The server supplies them.
  pace={before:async()=>{},after(){}},
  analysisTurn=async()=>{},
  waitedMs=0,
  onTimings=()=>{},
  // Told which step begins, for the progress bars.
  onStep=()=>{},
  // Told whether the owner pressed Stop, so a stopped post goes back in the queue instead of counting as failed.
  stopped=()=>false,
  // Also delete the kept copy after a successful analysis (off for the local AI, whose kept files belong to the saved library).
  cleanReady=false,
} = {}) {
  interruption(signal);
  // How long each step took, in milliseconds. A step inside another step is counted once, under its own name.
  const timings = waitedMs ? { waiting: Math.round(waitedMs) } : {};
  let inner = 0;
  const timed = async (name, fn) => {
    const began = performance.now(), outer = inner;
    inner = 0;
    onStep(name);
    try { return await fn(); }
    finally { const total = performance.now() - began; timings[name] = Math.round((timings[name] || 0) + total - inner); inner = outer + total; }
  };
  const root = await safeWorkspacePath(scratchRoot, { create: true });
  const attempt = await mkdtemp(path.join(root, 'video-attempt-'));
  const owner = { tag: OWNER_TAG, pid: process.pid, token: randomUUID(), createdAt: new Date().toISOString() };
  const result = baseResult(job, Boolean(fixturePath));
  // The download and the analysis each have their own time limit; waiting for a turn uses up neither.
  let attemptSignal = signals(signal, ATTEMPT_MS + 120_000);
  const rest = () => timed('waiting', () => pace.before(attemptSignal));
  // A Personafy reference post is media for its library; this cleaner must never delete it.
  const referenceJob = (job.collections || []).some((name) => String(name).trim().toLowerCase() === 'reference');
  const retainedRoot = await safeWorkspacePath(path.join(path.dirname(root), 'retained-media'), { create: true });
  const retainedDir = path.join(retainedRoot, String(job.id).replace(/[^A-Za-z0-9_-]/g, '_'));
  let keepMedia = true, prepared = false;
  let pageCaption = '';
  let pageUsername = '';
  let metadataRead = false;
  let coverSaved = false;
  // What the post page said is kept beside the video, so a post that was stopped or retried keeps its caption without opening the page again.
  let toolDownload = false;
  const usePage = (caption, username) => {
    metadataRead = true; pageCaption = caption; pageUsername = username;
    if (caption) { job.title = caption; result.caption = caption; result.title = caption.slice(0, 200); }
    else if (username) result.title = 'Instagram post from @' + username;
  };
  // The items of a slideshow or photo post; null for an ordinary video.
  let slides = null;
  const savePage = () => writeFile(path.join(attempt, PAGE_FILE), JSON.stringify({ photoOnly:result.extraction.photoOnly,warnings:result.extraction.warnings,read: metadataRead, caption: pageCaption, username: pageUsername, thumbnail: coverSaved ? result.thumbnail : null })).catch(error => {if(prepareOnly)throw error;});
  async function reusePage() {
    try {
      const page = JSON.parse(await readFile(path.join(retainedDir, PAGE_FILE), 'utf8'));
      toolDownload = true;
      // Preserve the original photo checks and any acquisition warnings on reuse.
      if(slides && page.photoOnly===true && slides.every(x=>x.kind==='image'))result.extraction.photoOnly=true;
      if(Array.isArray(page.warnings))result.extraction.warnings.push(...page.warnings.filter(x=>typeof x==='string'));
      if (page.read) usePage(String(page.caption || ''), String(page.username || ''));
      if (page.thumbnail) { result.thumbnail = page.thumbnail; coverSaved = true; }
      await savePage();
    } catch { /* kept by an earlier version, without page details */ }
  }
  try {
    await writeFile(path.join(attempt, OWNER_FILE), JSON.stringify(owner), { flag: 'wx' });
    let input = path.join(attempt, 'input.mp4');
    let bytes;
    // A failed attempt leaves its input in retained-media. Reuse it instead of downloading again.
    const kept = fixturePath ? null : await readSlides(retainedDir);
    if (kept) {
      try {
        for (const slide of kept) await copyFile(path.join(retainedDir, slide.name), path.join(attempt, slide.name), constants.COPYFILE_EXCL);
        await copyFile(path.join(retainedDir, SLIDES_FILE), path.join(attempt, SLIDES_FILE));
        slides = kept;
        bytes = await directoryBytes(attempt);
        result.extraction.mode = 'retained';
        await reusePage();
      } catch { slides = null; bytes = undefined; }
    }
    if (!fixturePath && !slides) {
      for (const name of ['input.mp4', 'normalized.webm']) {
        const candidate = path.join(retainedDir, name);
        try {
          const info = await stat(candidate);
          if (info.isFile() && info.size > 0 && info.size <= MAX_BYTES) {
            await copyFile(candidate, input, constants.COPYFILE_EXCL);
            bytes = info.size;
            result.extraction.mode = 'retained';
            await reusePage();
            result.extraction.warnings.push('Reused a saved video. No new download was needed.');
            break;
          }
        } catch {}
      }
    }
    if (fixturePath) {
      const fixture = await safeWorkspacePath(fixturePath, { directory: false });
      const info = await stat(fixture);
      if (!info.isFile() || info.size < 1 || info.size > MAX_BYTES) fail('SIZE_LIMIT', 'The test fixture is empty, non-regular, or over the size limit.');
      await copyFile(fixture, input, constants.COPYFILE_EXCL);
      bytes = info.size;
    } else if (!bytes) {
      // Never silently turn a fast local job into an unpaced external request.
      if(ready)fail('ACQUISITION_REQUIRED','The saved file changed. Retry through the download queue.');
      let downloaded;
      // Fetches the whole post when it is not one single video. page: already read, so it is not opened again.
      const wholePost = async (page) => {
        if (!page) await rest();
        let post;
        try { post = await timed('download', () => acquirePost({ job, directory: attempt, page, signal: attemptSignal })); }
        catch (error) {
          interruption(attemptSignal);
          if (error.safetyStop) throw new ProcessingError('INSTAGRAM_LOGIN_REQUIRED', 'Instagram asked for a sign-in or security check. Check the Research Agent browser before trying again.', { stopBatch: true });
          throw new ProcessingError(error.code || 'SLIDESHOW_FAILED', String(error.message || 'The pictures could not be downloaded.').slice(0, 300));
        } finally { pace.after(); }
        const saved = await saveSlides({ folder: attempt, items: post.items, ffmpeg: (args) => command(ffmpeg, args, attemptSignal) });
        // A partial carousel must not become a prepared post.
        if(prepareOnly && (post.reason||saved.problems.length))fail('SLIDESHOW_FAILED','Could not prepare every item.');
        if (!saved.slides.length) fail('SLIDESHOW_FAILED', post.reason || 'None of the pictures in this post could be downloaded.');
        // A partial download could be missing a video, so only suggest complete photo sets.
        result.extraction.photoOnly = !post.reason && !saved.problems.length && saved.slides.every(item => item.kind === 'image');
        slides = saved.slides;
        result.extraction.mode = 'slideshow';
        if (post.reason) result.extraction.warnings.push(post.reason);
        if (saved.problems.length) result.extraction.warnings.push('Not read: item ' + saved.problems.join(', ') + '.');
        return { bytes: await directoryBytes(attempt), page: post.page };
      };
      await rest();
      try { downloaded = await timed('download', () => download(job, input, { cobaltUrl, fetcher,publicFetcher }, attemptSignal)); pace.after(); }
      catch(error) {
        pace.after();
        interruption(attemptSignal);
        // One single picture is not a video either.
        if(acquirePost && (error.code==='NOT_VIDEO'||error.cause?.code==='NOT_VIDEO')){await rm(input,{force:true});downloaded=await wholePost();}
        else if(!acquireFallback || !['COBALT_UNAVAILABLE','COBALT_REJECTED','COBALT_HTTP','TUNNEL_REQUIRED'].includes(error.code))throw error;
        else{
        await rm(input,{force:true});
        await rest();
        // Inside the fallback there can be more than one request, so it gets the same pause and the same step timer.
        try { downloaded=await timed('download',()=>acquireFallback({job,attemptPath:attempt,inputPath:input,signal:attemptSignal,timed,slides:Boolean(acquirePost),rest:async()=>{pace.after();await rest();}}));pace.after(); }
        catch(fallbackError){pace.after();interruption(attemptSignal);
          if(fallbackError.code==='SLIDESHOW'&&acquirePost)downloaded=await wholePost(fallbackError.page);
          // Today's downloads are used up: this post waits for tomorrow instead of counting as failed.
          else if(fallbackError.code==='CAPTURE_DAILY_LIMIT')throw Object.assign(new ProcessingError(fallbackError.code,'Some posts were put back in the queue: the tool allows itself 40 backup downloads a day, to be gentle with Instagram. They can run tomorrow.'),{setAside:true});
          else throw new ProcessingError(fallbackError.code||'BROWSER_CAPTURE_FAILED',fallbackError.message,{retryable:false});}
        if(!slides){
        result.extraction.mode=downloaded.method;
        result.extraction.warnings.push('Cobalt failed; an alternative acquisition method was used. Browser recordings reproduce playback and are not original downloads.');
        }
        }
      }
      if (downloaded.skipped && acquirePost) downloaded = await wholePost();
      if (downloaded.skipped) {
        result.extraction.analysisStatus = 'skipped';
        result.extraction.reason = downloaded.skipped;
        keepMedia = referenceJob || downloaded.skipped === 'visual_reference';
        return { status: 'skipped', result };
      }
      bytes = downloaded.bytes;
      // Read the post page before analysis so the real caption wins over a visual description.
      // The cover image is saved now; a non-black ~2-second frame is only the fallback.
      if(readMetadata && !fixturePath){
        try{
          // When the download already read the page, it is not opened a second time.
          let metadata=downloaded.page;
          // A saved caption and cover avoid another Instagram visit and its waiting period.
          if(thumbnailRoot && !metadata?.thumbnailBase64){
            try{
              const cover=await readThumbnail(thumbnailRoot,thumbnailName(job.id));
              if(cover.length>2 && cover[0]===255 && cover[1]===216){
                // A grid cover avoids another image extraction, even when the caption still needs reading.
                if(!metadata && job.result?.caption)metadata={caption:job.result.caption};
                coverSaved=true;
                result.thumbnail='/api/thumbnails/'+thumbnailName(job.id);
              }
            }catch{/* A missing file needs the usual page read. */}
          }
          if(!metadata){await rest();try{metadata=await timed('pageRead',()=>readMetadata(job.url ?? job.sourceUrl));}finally{pace.after();}}
          usePage(captionText(metadata?.caption||''),usernameFromMeta(metadata,metadata?.caption||''));
          if(metadata?.thumbnailBase64 && thumbnailRoot){
            try{result.thumbnail=await saveThumbnail(thumbnailRoot,job.id,Buffer.from(metadata.thumbnailBase64,'base64'));coverSaved=true;}catch{}
          }
        }catch(error){
          // Leave DeepSeek's title when the page cannot be read safely. A missing
          // Personafy file is noted on the result so it is not silently ignored.
          if(prepareOnly&&error?.safetyStop)throw new ProcessingError('INSTAGRAM_LOGIN_REQUIRED','Check Instagram access.',{stopBatch:true});
          if(error?.dependencyMissing)result.extraction.warnings.push(error.message);
        }
      }
    }
    if(!fixturePath&&result.extraction.mode!=='retained')await savePage();
    // The next video may start downloading now. This one waits until the video before it has been analyzed.
    acquired();
    interruption(attemptSignal);
    if(!prepareOnly)await timed('waiting',()=>analysisTurn());
    interruption(signal);
    const prepareBegan = performance.now();
    onStep('prepare');
    attemptSignal = signals(signal, watchVideo || describeVideo ? ATTEMPT_MS + WATCH_MS : ATTEMPT_MS);
    // MediaRecorder's streaming WebM often has no duration header. Remux it
    // locally (without re-encoding) before the ordinary bounded media probe.
    // A recording kept from an earlier attempt needs the same repair (25 Dec 2026).
    const frames = [];
    let duration = 0;
    if (slides) {
      const parts = slides.map((slide) => ({ ...slide, path: path.join(attempt, slide.name) }));
      slides = parts;
      for (const slide of parts) {
        const label = `Item ${slide.position} of ${parts.length}`;
        if (slide.kind === 'image') { frames.push({ path: slide.path, timeSeconds: slide.position, label }); continue; }
        const info = JSON.parse(await command(ffprobe, ['-v', 'error', '-show_entries', 'format=duration:stream=codec_type', '-of', 'json', slide.path], attemptSignal));
        slide.seconds = Math.min(MAX_SECONDS, Number(info.format?.duration) || 0);
        slide.hasAudio = Boolean(info.streams?.some((stream) => stream.codec_type === 'audio'));
        duration += slide.seconds;
        if(!prepareOnly)frames.push(...(await sampleFrames(slide.path, slide.seconds, 3, `slide-${slide.position}-frame`)).map((frame) => ({ ...frame, timeSeconds: slide.position, label: label + ' (video)' })));
      }
      result.extraction = { ...result.extraction, downloadedBytes: bytes, durationSeconds: duration, slides: parts.length, hasAudio: parts.some((slide) => slide.hasAudio) };
    } else {
    if(result.extraction.mode.startsWith('browser_recording')||(result.extraction.mode==='retained'&&await isWebm(input))){
      const normalized=path.join(attempt,'normalized.webm');
      await command(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-protocol_whitelist','file','-format_whitelist','matroska,webm','-i',input,'-map','0:v:0','-map','0:a?','-c','copy','-f','webm','-y',normalized],attemptSignal);
      if((await stat(normalized)).size>MAX_BYTES)fail('SIZE_LIMIT','Normalized recording exceeds its size limit.');
      input=normalized;
    }
    const rawProbe = await command(ffprobe, [
      '-v', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm', '-show_entries',
      'format=duration:stream=codec_type,codec_name,width,height', '-of', 'json', input,
    ], attemptSignal);
    let probe;
    try { probe = JSON.parse(rawProbe); } catch { fail('PROBE_FAILED', 'Local media metadata could not be parsed.'); }
    const video = probe.streams?.find((stream) => stream.codec_type === 'video');
    duration = Number(probe.format?.duration);
    if (!video || !Number.isFinite(duration) || duration <= 0) fail('INVALID_MEDIA', 'The file has no video stream with a usable duration.');
    if (!(video.width > 0 && video.height > 0) || video.width * video.height > 3840 * 2160) {
      fail('DIMENSION_LIMIT', 'The video exceeds the supported 4K pixel budget.');
    }
    result.extraction = {
      ...result.extraction, downloadedBytes: bytes, durationSeconds: duration,
      width: video.width, height: video.height,
      hasAudio: Boolean(probe.streams?.some((stream) => stream.codec_type === 'audio')),
    };
    if (duration > MAX_SECONDS) {
      result.extraction.analysisStatus = 'skipped';
      result.extraction.reason = `Clip duration exceeds the ${MAX_SECONDS}-second POC limit.`;
      return { status: 'skipped', result };
    }
    }
    // Takes pictures spread evenly through a video.
    async function sampleFrames(source, length, most, prefix, fillGaps = false) {
    const taken = [];
    const frameCount = Math.min(most, Math.max(1, Math.ceil(length)));
    for (let index = 0; index < frameCount; index += 1) {
      // Extra pictures land between the first six samples.
      const fraction = fillGaps ? Math.round((index+1)*MAX_FRAMES/(frameCount+1))/MAX_FRAMES : (index+0.5)/frameCount;
      const timeSeconds = Number((fraction * length).toFixed(3));
      const framePath = path.join(attempt, `${prefix}-${index + 1}.jpg`);
      await command(ffmpeg, [
        '-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm',
        '-ss', String(timeSeconds), '-i', source, '-an', '-sn', '-dn', '-frames:v', '1',
        '-vf', "scale='min(640,iw)':'min(640,ih)':force_original_aspect_ratio=decrease", '-q:v', '4', '-y', framePath,
      ], attemptSignal);
      const frameStat = await stat(framePath).catch(() => null);
      if (!frameStat?.size || frameStat.size > 2 * 1024 * 1024) fail('FRAME_FAILED', 'A bounded video frame could not be extracted.');
      taken.push({ path: framePath, timeSeconds });
    }
    return taken;
    }
    timings.prepare = Math.round(performance.now() - prepareBegan);
    // Stop here before any model sees the post. The finally block moves the validated files.
    if(prepareOnly){
      // If Instagram gave no cover, use a real picture from the checked file now.
      // Do not overwrite a better cover that a separate repair already saved.
      if(thumbnailRoot&&!coverSaved&&!fixturePath){
        try{
          const frame=await pickThumbnailFrame({input:slides?null:input,attempt,frames,duration,ffmpeg,signal:attemptSignal,ensureFrames});
          if(frame){
            result.thumbnail=await retainFrameThumbnail({thumbnailRoot,attempt,framePath:frame,id:job.id,ffmpeg,signal:attemptSignal,missingOnly:true});
            coverSaved=true;
          }
        }catch{ /* A missing cover can still be repaired during analysis. */ }
        if(coverSaved&&result.extraction.mode!=='retained')await savePage();
      }
      interruption(attemptSignal);
      prepared=true;
      return {prepared:true};
    }
    // Gemini watches the real file first. If it cannot, the reason is noted and the older method below still runs.
    let videoNotes;
    if (analyze && watchVideo) {
      try {
        // These details explain the existing Gemini total without counting it twice.
        const onTiming=details=>Object.assign(timings,details);
        const watched = await timed('gemini', () => watchVideo({ job,onTiming, inputPath: input, ...(slides ? { items: slides } : {}), durationSeconds: duration, signal: attemptSignal }));
        videoNotes = watched?.notes;
        if (watched?.warning) result.extraction.warnings.push(watched.warning);
      } catch (error) {
        interruption(attemptSignal);
        // Without a backup the batch stops here. With one, the post is still finished today.
        if (error.code?.startsWith?.('GEMINI_') && !describeVideo) throw new ProcessingError(error.code, error.message + ' The batch stopped here. Start another batch later to carry on.', { stopBatch: true });
        result.extraction.warnings.push(describeVideo ? 'Gemini was not available, so the backup on this computer is used. ' + (error.code?.startsWith?.('GEMINI_') ? error.message : '') : 'Gemini could not watch this video, so the older method was used.');
      }
      interruption(attemptSignal);
      if (videoNotes) result.videoNotes = videoNotes;
    }
    // A full video description with screen text needs no extra OCR pictures.
    // Keep the original samples for incomplete notes, local vision and dark cover recovery.
    const framesBegan = performance.now();
    async function ensureFrames() {
      if (!slides && !frames.length) frames.push(...await sampleFrames(input, duration, MAX_FRAMES, 'frame'));
    }
    if (!videoNotes?.onScreenText?.length) await ensureFrames();
    if(thumbnailRoot&&!coverSaved&&!fixturePath){
      try{
        const frame=await pickThumbnailFrame({input:slides?null:input,attempt,frames,duration,ffmpeg,signal:attemptSignal,ensureFrames});
        if(frame)result.thumbnail=await retainFrameThumbnail({thumbnailRoot,attempt,framePath:frame,id:job.id,ffmpeg,signal:attemptSignal});
      }catch{interruption(attemptSignal);result.extraction.warnings.push('A usable thumbnail could not be saved; No preview is shown.');}
    }

    result.extraction.framesExtracted = frames.length;
    timings.prepare += Math.round(performance.now() - framesBegan);
    // Whisper and OCR are the backup: each runs only when Gemini gave no speech or no on-screen text.
    const needSpeech = !videoNotes?.speech?.trim(), needText = !videoNotes?.onScreenText?.length;
    if (!needSpeech) { result.transcript = videoNotes.speech; result.extraction.transcriptionStatus = 'extracted'; }
    if (!needText) result.ocr = videoNotes.onScreenText.map((text) => ({ text }));
    let audioPath;
    const audioPaths = [];
    // One sound track for a video; for a slideshow, one for each of its first three videos with sound.
    const sounds = slides ? slides.filter((slide) => slide.hasAudio).slice(0, 3).map((slide) => slide.path) : [input];
    if (needSpeech && result.extraction.hasAudio && (analyze || nativeExtract)) {
      try {
        for (const [index, source] of sounds.entries()) {
        audioPath = path.join(attempt, index ? `audio-${index + 1}.wav` : 'audio.wav');
        await command(ffmpeg, [
          '-nostdin', '-hide_banner', '-loglevel', 'error', '-protocol_whitelist', 'file', '-format_whitelist', 'mov,matroska,webm',
          '-i', source, '-t', String(MAX_SECONDS), '-vn', '-sn', '-dn', '-ac', '1', '-ar', '16000',
          '-c:a', 'pcm_s16le', '-fs', String(6 * 1024 * 1024), '-y', audioPath,
        ], attemptSignal);
        const audio = await stat(audioPath);
        if (!audio.size || audio.size > 6 * 1024 * 1024) fail('AUDIO_LIMIT', 'The audio extraction exceeded its limit.');
        result.extraction.audioExtracted = true;
        audioPaths.push(audioPath);
        }
      } catch (error) {
        interruption(attemptSignal);
        result.extraction.warnings.push('Audio extraction failed; visual evidence remains available.');
      }
    }
    audioPath = audioPaths[0];
    if (needSpeech && !nativeExtract && !extract) result.extraction.warnings.push('No local speech-to-text backend is configured; a transcript has not been generated.');
    if (nativeExtract && (needSpeech || needText)) {
      const evidence=await nativeExtract({audioPath,frames:needText?frames:[],signal:attemptSignal});
      for(const extra of audioPaths.slice(1)){
        const more=await nativeExtract({audioPath:extra,frames:[],signal:attemptSignal});
        evidence.transcript=[evidence.transcript,more.transcript].filter(Boolean).join('\n')||null;
        evidence.timings={...evidence.timings,whisper:(evidence.timings?.whisper||0)+(more.timings?.whisper||0)};
      }
      interruption(attemptSignal);
      Object.assign(timings,evidence.timings);
      if(needSpeech){result.transcript=evidence.transcript;result.extraction.transcriptionStatus=evidence.transcript?'extracted':'unavailable';}
      if(needText)result.ocr=evidence.ocr;
      result.extraction.warnings.push(...evidence.warnings);
    }
    if (extract && !slides && (needSpeech || needText)) {
      try {
        const evidence=await extract({inputPath:input,attemptPath:attempt,signal:attemptSignal});
        if(needSpeech){result.transcript=evidence.transcript;result.extraction.transcriptionStatus=evidence.transcript?'extracted':'unavailable';}
        if(needText)result.ocr=evidence.ocr;
        result.extraction.warnings.push(...evidence.warnings);
      } catch { interruption(attemptSignal);result.extraction.warnings.push('Analyzer extraction failed; retry after checking its local dependencies.'); }
    }
    if (!analyze) return { status: 'needs_analysis', result };
    // The backup video watcher. DeepSeek must never have to guess a video from a few loose words.
    if (describeVideo && !videoNotes) {
      try {
        videoNotes = await timed('backup', async () => {
          // Reuse OCR frames and fill gaps to avoid decoding six pictures twice.
          const pictures = slides ? spread(frames, LOCAL_VIDEO_FRAMES) : [...frames];
          const extra = Math.min(LOCAL_VIDEO_FRAMES, Math.ceil(duration)) - frames.length;
          if (!slides && extra > 0) {
            pictures.push(...await sampleFrames(input, duration, extra, 'backup', true));
            pictures.sort((a,b) => a.timeSeconds - b.timeSeconds);
          }
          return describeVideo({ job, transcript: result.transcript, ocr: result.ocr, signal: attemptSignal, frames: slides ? await smaller(pictures) : pictures });
        });
      } catch (error) {
        interruption(attemptSignal);
        if (stopped()) throw Object.assign(Error('The run was stopped before this video was analyzed.'), { requeue: true });
        // The graphics card is busy: put the post back and stop, instead of saving a poor answer.
        if (error.unavailable) throw new ProcessingError('BACKUP_UNAVAILABLE', 'Gemini is not available now, and neither is the backup. ' + error.message + ' The batch stopped here; nothing was lost.', { stopBatch: true });
        result.extraction.warnings.push('The backup could not describe this post either.');
        result.analysisFailure = 'Gemini and the backup on this computer both could not describe this post. The file was kept, so Try again needs no new download.';
        return { status: 'failed', result };
      }
      interruption(attemptSignal);
      if (videoNotes) {
        result.videoNotes = videoNotes;
        // "(upbeat music)" is not speech, so the cleaned words are kept.
        result.transcript = videoNotes.speech || null;
      }
    }
    // The backup model gets smaller copies of the pictures; their small text was already read by the text reader.
    async function smaller(pictures) {
      const copies = [];
      for (const [index, picture] of pictures.entries()) {
        const copy = path.join(attempt, `backup-${index + 1}.jpg`);
        await command(ffmpeg, ['-nostdin', '-hide_banner', '-loglevel', 'error', '-i', picture.path, '-frames:v', '1', '-vf', "scale='min(640,iw)':'min(640,ih)':force_original_aspect_ratio=decrease", '-q:v', '4', '-y', copy], attemptSignal);
        copies.push({ ...picture, path: copy });
      }
      return copies;
    }
    // With vision finished, the next post can start while this summary runs.
    if(summaryTurn)await timed('waiting',summaryTurn);
    let analyzed;
    // The free local analysis reads at most six pictures, and small ones.
    const shown = slides && !videoNotes ? await smaller(spread(frames, 6)) : frames;
    try {
      analyzed = await timed('summary', () => abortable(analyze({ job, frames: shown, audioPath, transcript:result.transcript, ocr:result.ocr, durationSeconds: duration, signal: attemptSignal, fixture: Boolean(fixturePath), ...(videoNotes ? { videoNotes } : {}) }), attemptSignal));
    } catch (error) {
      interruption(attemptSignal);
      if (stopped()) throw Object.assign(Error('The run was stopped before this video was analyzed.'), { requeue: true });
      result.extraction.warnings.push('Research provider is unavailable or failed. Analysis remains incomplete. Retry when the provider is available.');
      result.analysisFailure='Analysis failed. Your transcript and on-screen text were saved. Check the provider settings before trying again.';
      return { status: 'failed', result };
    }
    interruption(attemptSignal);
    // The media smoke test checks decoding only and deliberately supplies no research.
    if (fixturePath && analyzed?.summary === null) return { status: 'needs_analysis', result };
    if (!analyzed || typeof analyzed.summary !== 'string' || !analyzed.summary.trim()) {
      result.analysisFailure='The analysis returned no usable summary. Your transcript and on-screen text were saved.';
      return { status: 'failed', result };
    }
    // Copy only research fields. Never persist provider internals or file paths.
    for (const field of ['summary', 'transcript', 'title']) {
      if (typeof analyzed[field] === 'string') result[field] = analyzed[field].slice(0, 40_000);
    }
    if (metadataRead) result.title = pageCaption || (pageUsername ? 'Instagram post from @' + pageUsername : result.title || 'Instagram post '+job.id);
    for (const field of ['visualFindings', 'claims', 'recommendations']) {
      if (Array.isArray(analyzed[field])) result[field] = analyzed[field].slice(0, 100);
    }
    for(const field of ['validationWarnings','savedAnswerDetails','inputWarnings','sorting','needsReview',/* Where DeepSeek says the post belongs: CoachLab or Personafy. */'destinations','topic'])if(analyzed[field])result[field]=analyzed[field];
    if(analyzed.analysisKey)result.analysisKey=analyzed.analysisKey;
    if(analyzed.reused)result.reused=true;
    if(normalizeRecipe(analyzed.recipe))result.recipe=normalizeRecipe(analyzed.recipe);
    if(normalizeAnswers(analyzed.answers))result.answers=normalizeAnswers(analyzed.answers);
    result.verification = analyzed.verification === 'PARTIALLY VERIFIED' ? 'PARTIALLY VERIFIED' : 'NOT VERIFIED';
    if (analyzed.provenance && typeof analyzed.provenance === 'object') {
      result.provenance = JSON.parse(JSON.stringify(analyzed.provenance).split(attempt).join('[temporary evidence]'));
    }
    if(['visual_reference','excluded_collection','insufficient_content'].includes(analyzed.skipReason)){keepMedia=referenceJob||analyzed.skipReason==='visual_reference';result.skipReason=analyzed.skipReason;result.classificationReason=analyzed.classificationReason||null;result.recommendations=[];result.verification='NOT VERIFIED';result.extraction.visionStatus='not_analyzed';if(analyzed.usage)result.usage=analyzed.usage;return {status:'skipped',result};}
    const researchComplete = Boolean(result.transcript?.trim()) && analyzed.researchStatus === 'complete' && analyzed.sourceVerification === 'completed';
    result.researchStatus = result.transcript?.trim() ? 'requires_verification' : 'visual_only';
    result.extraction.analysisStatus = researchComplete ? 'completed' : 'required';
    result.extraction.visionStatus = videoNotes ? 'analyzed' : ['local-evidence-rules','deepseek'].includes(analyzed.provenance?.provider) ? 'not_analyzed' : 'analyzed';
    if(analyzed.usage)result.usage=analyzed.usage;
    result.extraction.transcriptionStatus = result.transcript ? 'provided_by_local_analyzer' : 'unavailable';
    if (fixturePath) {
      result.title = `TEST FIXTURE: ${job.title || 'synthetic clip'}`;
      result.verification = 'NOT VERIFIED';
    }
    if (researchComplete) result.researchStatus = 'complete';
    keepMedia = referenceJob;
    return { status: researchComplete && !fixturePath ? 'completed' : 'needs_analysis', result };
  } catch (error) {
    if (error instanceof ProcessingError || error.requeue) throw error;
    interruption(attemptSignal);
    throw new ProcessingError('PROCESSING_FAILED', 'The media extraction or local analysis failed.', {
      retryable: error.retryable === true, retryAfterMs: error.retryAfterMs, cause: error,
    });
  } finally {
    result.timings = timings;
    onTimings(timings);
    // Only delete the directory created by this invocation, after resolving it.
    await safeWorkspacePath(root);
    await safeWorkspacePath(attempt);
    if (path.dirname(attempt) !== root || !path.basename(attempt).startsWith('video-attempt-')) {
      fail('UNSAFE_CLEANUP', 'Refused to remove a directory not owned by this media attempt.');
    }
    const currentOwner = await readOwner(attempt);
    if (!currentOwner || currentOwner.token !== owner.token || currentOwner.pid !== process.pid) {
      fail('UNSAFE_CLEANUP', 'The scratch ownership marker is missing or changed; the directory was preserved.');
    }
    if(prepareOnly){
      // Never replace an older retained folder or keep a failed partial download.
      if(prepared && result.extraction.mode!=='retained'){
        try{await rename(attempt,retainedDir);}
        catch(error){await rm(attempt,{recursive:true,force:true});throw error;}
      }else await rm(attempt,{recursive:true,force:true});
    } else if (ready && (keepMedia || referenceJob || !(cleanReady || toolDownload))) {
      // Retained inputs belong to the saved library. Remove only this attempt's scratch copy.
      await rm(attempt,{recursive:true,force:true});
      result.extraction.mediaKept=result.extraction.mode==='retained';
    } else if (!referenceJob && !keepMedia) {
      // Successful analysis: delete the downloaded video, audio and frames, but keep the
      // thumbnail and all research text. Count the bytes so the dashboard can show the saving.
      const freed = await directoryBytes(attempt) + await directoryBytes(retainedDir);
      await rm(attempt, { recursive: true, force: true });
      await rm(retainedDir, { recursive: true, force: true }).catch(() => {});
      result.extraction.mediaFreedBytes = freed;
    } else {
      // Failed acquisition keeps a local copy for a later retry.
      await rm(retainedDir, { recursive: true, force: true }).catch(() => {});
      await mkdir(path.dirname(retainedDir), { recursive: true });
      await rename(attempt, retainedDir);
      result.extraction.mediaKept = true;
    }
  }
}

async function nearlyBlack(path,ffmpeg,signal){
  try{
    // command() gives back the printed text itself. Reading it as {stdout} made every frame look black (25 Dec 2026).
    const stdout=await command(ffmpeg,['-v','error','-i',path,'-vf','signalstats,metadata=print:file=-','-f','null','-'],signal);
    const match=stdout.match(/YAVG=([\d.]+)/);
    return Boolean(match&&Number(match[1])<24);
  }catch{return true;}
}
async function pickThumbnailFrame({input,attempt,frames,duration,ffmpeg,signal,ensureFrames}){
  const target=Math.min(2,Math.max(0.2,duration/2));
  const candidate=path.join(attempt,'thumbnail-source.jpg');
  // input is empty for a slideshow: its first picture that is not black is used.
  if(!input){for(const frame of frames)if(!(await nearlyBlack(frame.path,ffmpeg,signal)))return frame.path;return null;}
  try{
    await command(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-ss',String(target.toFixed(3)),'-i',input,'-an','-sn','-dn','-frames:v','1','-vf',"scale='min(640,iw)':'min(640,ih)':force_original_aspect_ratio=decrease",'-q:v','4','-y',candidate],signal);
    if(!(await nearlyBlack(candidate,ffmpeg,signal)))return candidate;
  }catch{}
  // A dark first choice still gets the full set of backup pictures.
  await ensureFrames();
  const ordered=[...frames].sort((a,b)=>Math.abs(a.timeSeconds-2)-Math.abs(b.timeSeconds-2));
  for(const frame of ordered){if(!(await nearlyBlack(frame.path,ffmpeg,signal)))return frame.path;}
  return null;
}
export async function retainFrameThumbnail({thumbnailRoot,attempt,framePath,id,ffmpeg='ffmpeg',signal,missingOnly=false}){const retainedRoot=await safeWorkspacePath(thumbnailRoot,{create:true});const small=path.join(attempt,'thumbnail.jpg');await command(ffmpeg,['-nostdin','-hide_banner','-loglevel','error','-protocol_whitelist','file','-i',framePath,'-frames:v','1','-vf',"scale=320:320:force_original_aspect_ratio=decrease",'-q:v','5','-threads','1','-y',small],signal);return saveThumbnail(retainedRoot,id,await readFile(small),{missingOnly});}
