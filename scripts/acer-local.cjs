// The Acer launcher permits local tools and documentation. Only the approved
// split transport below may open a connection to the official DeepSeek host.
const net = require('node:net');
const { AsyncLocalStorage } = require('node:async_hooks');
const approved = new AsyncLocalStorage();
const connect = net.Socket.prototype.connect;
const hosts = new Set(['127.0.0.1','localhost','::1','docs.python.org','www.sqlite.org','nodejs.org','ffmpeg.org']);
net.Socket.prototype.connect = function (...args) {
  const options = Array.isArray(args[0]) ? args[0][0] : args[0];
  const host = typeof options === 'object' ? options.host : args[1];
  if (!hosts.has(host) && !(host === 'api.deepseek.com' && approved.getStore() === true))
    throw Error('Outside the local research connection policy');
  return connect.apply(this, args);
};
module.exports = function approvedTextRequest(url, options) {
  if (url !== 'https://api.deepseek.com/chat/completions' || options.method !== 'POST' || options.redirect !== 'error')
    throw Error('Unexpected split endpoint');
  return approved.run(true, () => fetch(url, options));
};
// Lets the tool find this guarded sender without loading the guard a second time.
globalThis[Symbol.for('research-tool.approved-text-request')] = module.exports;
