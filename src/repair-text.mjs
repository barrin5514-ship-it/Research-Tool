// Instagram's export files store emoji and accents in a broken way: "\u00f0\u009f\u0091\u008a" instead of one emoji. This puts them back.
// Text that is already fine is returned unchanged.
const BROKEN=/[\u00c2-\u00df][\u0080-\u00bf]|[\u00e0-\u00ef][\u0080-\u00bf ]{2}|[\u00f0-\u00f4][\u0080-\u00bf ]{3}/g;
export function repairText(text){
  if(typeof text!=='string'||!/[\u00c2-\u00f4][\u0080-\u00bf]/.test(text))return text;
  const out=text.replace(BROKEN,part=>{
    if(!/[\u0080-\u00bf]/.test(part))return part;
    // Some of these hidden characters were saved as an ordinary space.
    try{const good=new TextDecoder('utf-8',{fatal:true}).decode(Buffer.from(part.replace(/ /g,'\u00a0'),'latin1'));return good;}catch{return part;}
  });
  // A title cut off in the middle of an emoji leaves a broken end.
  return out.replace(/[\u00e0-\u00f4][\u0080-\u00bf ]*[\u0080-\u00bf][\u0080-\u00bf ]*(\u2026?)$/,'$1').trim();
}
