// Small pieces of the dashboard's sync controls, kept apart so they can be tested (owner, 20 Dec 2026).

// The hand-off switches are redrawn only when their saved values change. The post list changes every few seconds during a sync, and redrawing
// the switches then cleared ticks the owner had just made.
export function switchKey(value){return JSON.stringify([Boolean(value?.enabled),Boolean(value?.backfill)]);}

// A POST that takes no save lock. Sync now waits for the whole sync, so it must not block "Save auto-sync settings" and the other saves meanwhile.
export async function postJson(path,body={},{token,fetchImpl=fetch}={}){const response=await fetchImpl(path,{method:'POST',headers:{'content-type':'application/json','x-research-token':token},body:JSON.stringify(body)});const result=await response.json();if(!response.ok)throw Error(result.error);return result;}
