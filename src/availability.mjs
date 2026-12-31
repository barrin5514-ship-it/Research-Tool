// Only positive, exact post evidence can restore a link. Missing public pages prove nothing.
import {onInstagramMediaServer} from './instagram-post-data.mjs';
import {fetchShoppingImage} from './brave.mjs';
import {prepareJpeg} from './post-enrichment.mjs';

const day=86400000;
export function decision(row,reason,now){
  if(reason==='available'||reason==='trash')return {state:reason};
  // Private links and archives get another chance every week. Only positive evidence unhides them.
  if(reason==='private'||['private','archived'].includes(row.state))
    return {state:reason==='private'?'private':row.state,since:row.since??now,step:0,next:now+7*day};
  // A temporary failure or conflicting evidence never advances the archive clock.
  if(!['redirected','unavailable'].includes(reason))
    return {state:'review',since:null,step:0,next:now+day};
  const since=row.since??now;
  const step=(row.step||0)+(row.since!=null&&now>=row.next?1:0);
  // Require distinct follow-ups even if the computer was asleep for a week.
  if(step>=3&&now>=since+7*day)return {state:'archived',since,step,next:now+7*day};
  return {state:'review',since,step,next:Math.max(since+[1,3,7][step]*day,step>row.step?now+day:0)};
}

export function recordCheck(store,id,result,reason,now){
  // Store both rows together so restarting cannot lose a follow-up deadline.
  store.transaction(()=>{
    store.setPostCheck(id,result.state,now);
    if(result.next)store.db.prepare('INSERT INTO availability VALUES(?,?,?,?,?)')
      .run(id,result.since,result.step,result.next,reason);
    if(['trash','private','archived'].includes(result.state))
      store.setSetting('personafy-waiting',store.setting('personafy-waiting',[]).filter(code=>code!==id));
  });
}

// Ignore scripts, avatars, links to suggested posts and third-party image hosts.
export function embedImage(html,id){
  const clean=html.replace(/<(script|style)\b[^>]*>[\s\S]*?<\/\1>/gi,'').replace(/<!--[\s\S]*?-->/g,'');
  if(/<iframe[^>]*captcha|<input[^>]*password/i.test(clean)||/captcha|too many requests|try again later|suspicious activity|challenge_required|login_required/i.test(clean.replace(/<[^>]*>/g,' ')))
    throw Object.assign(Error('Instagram access check.'),{safetyStop:true});
  for(const [,attrs,body] of clean.matchAll(/<a\b([^>]*)>([\s\S]*?)<\/a>/gi)){
    if(!/\sclass="[^"]*\bEmbeddedMedia\b/.test(attrs))continue;
    const href=attrs.match(/\shref="([^"]+)"/)?.[1]?.split('?')[0];
    if(!['p','reel'].some(type=>href==='https://www.instagram.com/'+type+'/'+id+'/'))continue;
    const img=body.match(/<img\b[^>]*\sclass="[^"]*\bEmbeddedMediaImage\b[^>]*>/i)?.[0];
    const src=img?.match(/\ssrc="([^"]+)"/)?.[1]?.replaceAll('&amp;','&');
    if(onInstagramMediaServer(src))return src;
  }
  return null;
}

export async function publicPreview(id,request=fetch){
  if(!/^[\w-]{3,30}$/.test(id))return null;
  // No session cookies, no redirects and a bounded response even on a bad page.
  const response=await request('https://www.instagram.com/p/'+id+'/embed/',{redirect:'manual',signal:AbortSignal.timeout(18000)});
  if(!response.ok){
    await response.body?.cancel();
    if([401,403,429].includes(response.status)||/login|challenge|checkpoint/i.test(response.headers.get('location')||''))
      throw Object.assign(Error('Instagram access check.'),{safetyStop:true});
    return null;
  }
  const chunks=[];
  let size=0;
  for await(const chunk of response.body){
    size+=chunk.length;
    if(size>1500000)return null;
    chunks.push(chunk);
  }
  const url=embedImage(Buffer.concat(chunks).toString(),id);
  if(!url)return null;
  // Restrict the decoder to actual image bytes before converting to a bounded JPEG.
  const {bytes}=await fetchShoppingImage(url);
  if(!/^ffd8ff|^89504e470d0a1a0a|^52494646........57454250/.test(bytes.subarray(0,12).toString('hex')))return null;
  return prepareJpeg(bytes);
}
