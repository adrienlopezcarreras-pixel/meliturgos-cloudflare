// Strict adapter for local structured planning; never invent missing evidence.
const fields=['DECISION','FICHIERS','CHANGEMENTS','REUTILISATION','TESTS','RISQUES','ROLLBACK','CRITERES_DE_FIN','LIVE_CHECKS'];
export function decodeMax2LocalPlanJson(raw){
 const fail=()=>{throw Object.assign(Error('IMPLEMENTATION_QUALITY_CONTRACT_MISSING'),{code:'IMPLEMENTATION_QUALITY_CONTRACT_MISSING'});};
 if(typeof raw!=='string'||raw.length>4000)fail();
 const source=raw.trim().replace(/^```json\s*([\s\S]*?)\s*```$/i,'$1');
 let value;try{value=JSON.parse(source);}catch{fail();}
 if(!value||Array.isArray(value)||typeof value!=='object'||Object.keys(value).length!==fields.length||!fields.every(k=>Object.hasOwn(value,k))||!['IMPLEMENT','VERIFY_EXISTING'].includes(value.DECISION))fail();
 // JSON.parse collapses duplicate keys; count decoded top-level keys before accepting.
 const keys=[...source.matchAll(/"(?:[^"\\]|\\.)*"\s*:/g)].map(m=>JSON.parse(m[0].replace(/\s*:$/,'')));
 if(keys.length!==fields.length||new Set(keys).size!==fields.length)fail();
 const lines=[];for(const k of fields){const v=value[k];const parts=Array.isArray(v)&&k!=='DECISION'?v:[v];if(!parts.length||parts.some(s=>typeof s!=='string'||/[\r\n\u0000-\u001f]/.test(s)))fail();if(parts.some(s=>!s.trim())&&!(k==='LIVE_CHECKS'&&value.DECISION==='IMPLEMENT'&&v===''))fail();if(parts.some(s=>/[\u007f-\u009f\u2028\u2029]/.test(s)))fail();const text=parts.map(s=>s.trim()).join('; ');if(!text&&!(k==='LIVE_CHECKS'&&value.DECISION==='IMPLEMENT'))fail();if(k==='LIVE_CHECKS'&&value.DECISION==='IMPLEMENT')continue;lines.push(k+': '+text);}
 return lines.join('\n');
}
