import {setTimeout as sleep} from 'node:timers/promises';
// Keeps Instagram requests at least 20 seconds apart. Work that never touches Instagram (Gemini, DeepSeek, reading speech) does not wait here.
// Only one download runs at a time, so one shared clock is enough.
export const INSTAGRAM_GAP_MS=20_000;
export function createInstagramPace({gapMs=INSTAGRAM_GAP_MS,now=Date.now,wait=(ms,signal)=>sleep(ms,undefined,{signal})}={}){
  let last=-Infinity;
  return {
    // Call before a request: waits for whatever is left of the 20 seconds.
    async before(signal){const left=last+gapMs-now();if(left>0)await wait(left,signal);},
    // Call when a request has finished, whether or not it worked.
    after(){last=now();},
  };
}
