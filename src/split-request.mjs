// Sends the approved text-only request to DeepSeek when the owner picks the paid option.
// scripts/acer-local.cjs also does this, but loading it blocks every other website for the whole tool, Instagram included.
// So the guard is used only when the launcher already loaded it; otherwise this plain sender is used.
const ADDRESS = 'https://api.deepseek.com/chat/completions';

// The one address, by POST, and never following a redirect to somewhere else.
async function plainRequest(url, options) {
  if (url !== ADDRESS || options?.method !== 'POST' || options.redirect !== 'error') throw Error('Unexpected split endpoint');
  return fetch(url, options);
}

export async function splitTransport() {
  // The guard leaves this mark when the launcher loads it (Research Local.cmd).
  return globalThis[Symbol.for('research-tool.approved-text-request')] || plainRequest;
}
