// 25 Dec 2026: turning the DeepSeek option on loaded a network guard that blocked the whole tool from Instagram.
// These tests start small separate programs, because the guard changes the network for the whole program it is loaded in.
import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
const run = promisify(execFile);
const root = fileURLToPath(new URL('..', import.meta.url));
// Runs a snippet and gives back what it printed. No outside connection is ever made.
const child = async (code, args = []) => (await run(process.execPath, [...args, '--input-type=module', '-e', code], { cwd: root })).stdout.trim();

test('turning on the DeepSeek option leaves the rest of the network alone', async () => {
  const printed = await child(`import net from 'node:net';const before=net.Socket.prototype.connect;
    const {splitTransport}=await import('./src/split-request.mjs');const send=await splitTransport();
    console.log(typeof send, net.Socket.prototype.connect===before);`);
  assert.equal(printed, 'function true');
});

test('the DeepSeek sender goes only to the one approved address, by POST, without following redirects', async () => {
  const printed = await child(`let sent=0;globalThis.fetch=async()=>{sent++;return 'ok';};
    const {splitTransport}=await import('./src/split-request.mjs');const send=await splitTransport();const good='https://api.deepseek.com/chat/completions',post={method:'POST',redirect:'error'};
    let refused=0;for(const [u,o] of [['https://example.com/chat/completions',post],[good+'/x',post],[good,{method:'GET',redirect:'error'}],[good,{method:'POST',redirect:'follow'}],[good,undefined]]){try{await send(u,o);}catch{refused++;}}
    await send(good,post);console.log(refused,sent);`);
  assert.equal(printed, '5 1');
});

test('a tool started with the offline guard keeps using it', async () => {
  const printed = await child(`import {createRequire} from 'node:module';const guard=createRequire(process.cwd()+'/x.js')('./scripts/acer-local.cjs');
    const {splitTransport}=await import('./src/split-request.mjs');console.log(await splitTransport()===guard);`, ['--require', './scripts/acer-local.cjs']);
  assert.equal(printed, 'true');
});

test('the server never loads the guard by itself', async () => {
  assert.doesNotMatch(await readFile(new URL('../src/server.mjs', import.meta.url), 'utf8'), /acer-local/);
});
