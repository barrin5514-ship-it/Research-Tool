import { homedir } from 'node:os';
import {localPost,postUrl} from './local-posts.mjs';
import {pathToFileURL} from 'node:url';
// The folder is built from whoever is signed in, so no personal user name is written in this public file.
// On this laptop Personafy lives in Documents/Codex/BoloApps (it was Documents/ChatGPT on the old PC).
const root=`${homedir().replace(/\\/g, '/')}/Documents/Codex/BoloApps/Persona Phi/src/media/`;
// The real post is private: its code is read from local-private/test-posts.json (ignored by Git).
const {createCobaltRetriever}=await import(pathToFileURL(root+'cobalt.ts').href);
const {publicFetch}=await import(pathToFileURL(root+'public-fetch.ts').href);
try {const got=await createCobaltRetriever(new URL('http://127.0.0.1:9100/')).retrieve(postUrl(localPost('demo')),{fetch:publicFetch,caps:{image:83886080,video:83886080}});console.log(JSON.stringify({control:'Personafy actual adapter, read-only import',success:true,bytes:got.file.bytes.length}));}catch(e){console.log(JSON.stringify({control:'Personafy actual adapter, read-only import',success:false,reason:e.reason,message:e.message}));}
