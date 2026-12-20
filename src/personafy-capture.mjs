// The one place that loads Personafy's capture files (read-only; they are never changed).
// They live outside this project, so they are loaded only when needed and checked. If
// the folder is moved or the files change, the Instagram features report a clear
// message and the rest of the Research Library keeps working.
import { homedir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';

// The folder is built from whoever is signed in, so no personal user name is written in this public file.
// On this laptop Personafy lives in Documents/Codex/BoloApps (it was Documents/ChatGPT on the old PC).
export const DEFAULT_PERSONAFY_MEDIA_DIR = `${homedir().replace(/\\/g, '/')}/Documents/Codex/BoloApps/Persona Phi/src/media/`;

// RESEARCH_PERSONAFY_MEDIA_DIR can point somewhere else if the folder ever moves.
export const personafyMediaDir = () => process.env.RESEARCH_PERSONAFY_MEDIA_DIR || DEFAULT_PERSONAFY_MEDIA_DIR;

// What this tool uses from each file. A file without these has changed shape.
const NEEDED = {
  'browser-capture.ts': ['findSignInBrowser', 'ChromeCapturer'],
  'devtools-browser.ts': ['profileProcesses', 'startDevtoolsBrowser'],
  'public-fetch.ts': ['publicFetch'],
};

// An error with a plain explanation. "dependencyMissing" tells the rest of the tool
// to show this message as it is, and not to mistake it for an Instagram problem.
function unavailable(file, dir, detail) {
  const message = `Instagram features are off: the Personafy capture file "${file}" could not be loaded from ${dir} `
    + `(${String(detail).split('\n')[0].slice(0, 200)}). Put the Personafy files back, then restart the Research Tool. Everything else still works.`;
  return Object.assign(new Error(message), { code: 'PERSONAFY_CAPTURE_UNAVAILABLE', dependencyMissing: true, retryable: false });
}

export async function loadPersonafyModule(file, { dir = personafyMediaDir() } = {}) {
  let loaded;
  try {
    loaded = await import(pathToFileURL(join(dir, file)).href);
  } catch (error) {
    const reason = error?.code === 'ERR_MODULE_NOT_FOUND' ? 'the file or something it needs was not found' : error?.message || 'it could not be read';
    throw unavailable(file, dir, reason);
  }
  const lost = (NEEDED[file] || []).filter(name => typeof loaded[name] !== 'function');
  if (lost.length) throw unavailable(file, dir, `it no longer provides ${lost.join(', ')}`);
  return loaded;
}
