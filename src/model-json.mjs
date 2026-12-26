// DeepSeek sometimes adds stray characters after a complete answer. The answer is paid for and fine, so only the extra part is dropped.
export function parseModelJSON(text){
  try{return JSON.parse(text);}
  catch(error){
    const start=String(text??'').indexOf('{');if(start<0)throw error;
    let depth=0,inString=false;
    for(let i=start;i<text.length;i++){
      const c=text[i];
      if(inString){if(c==='\\')i++;else if(c==='"')inString=false;continue;}
      if(c==='"')inString=true;else if(c==='{')depth++;else if(c==='}'&&--depth===0)return JSON.parse(text.slice(start,i+1));
    }
    throw error; // Cut off before the end: not usable.
  }
}
