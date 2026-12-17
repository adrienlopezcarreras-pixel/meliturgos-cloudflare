// Strict adapter for local structured planning; never invent missing evidence.
const fields=['DECISION','FICHIERS','CHANGEMENTS','REUTILISATION','TESTS','RISQUES','ROLLBACK','CRITERES_DE_FIN','LIVE_CHECKS'];
// Only the selected plan is converted. Receipts and digests always use the raw output.
export function localPlanText(raw, version, files){
 if(version===undefined||version===2)return raw;
 if(![3,4,5,6].includes(version)||(version===6&&(!Array.isArray(files)||files.length!==2)))throw new Error('MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID');
 return decodeMax2LocalPlanJson(raw,version,files);
}

export function decodeMax2LocalPlanJson(raw,version,files){
 const fail=()=>{throw Object.assign(Error('IMPLEMENTATION_QUALITY_CONTRACT_MISSING'),{code:'IMPLEMENTATION_QUALITY_CONTRACT_MISSING'});};
 if(typeof raw!=='string'||raw.length>4000)fail();
 const source=raw.trim().replace(/^```json\s*([\s\S]*?)\s*```$/i,'$1');
 let value;try{value=JSON.parse(source);}catch{fail();}
 if(!value||Array.isArray(value)||typeof value!=='object'||Object.keys(value).length!==fields.length||!fields.every(k=>Object.hasOwn(value,k))||!['IMPLEMENT','VERIFY_EXISTING'].includes(value.DECISION))fail();
 // JSON.parse collapses duplicate keys; count decoded top-level keys before accepting.
 const keys=[...source.matchAll(/"(?:[^"\\]|\\.)*"\s*:/g)].map(m=>JSON.parse(m[0].replace(/\s*:$/,'')));
 if(keys.length!==fields.length||new Set(keys).size!==fields.length)fail();
 // V5 and V6 commit to string-only fields. Historical arrays remain readable.
 if(version===5||version===6){
  const schema=createMax2LocalPlanSchema();
  if(schema.required.some(k=>typeof value[k]!==schema.properties[k].type))fail();
  if(value.DECISION==='IMPLEMENT'&&value.LIVE_CHECKS!=='')fail();
  const paths=new Set(value.FICHIERS.split(/[\s,;]+/));
  if(!Array.isArray(files)||!files.some(f=>f?.path&&paths.has(f.path)))fail();
  if(version===6&&(files.length!==2||[...paths].some(path=>path&&!files.some(f=>f?.path===path))))fail();
  const placeholder=/^(?:yes|no|none|null|true|false|n[/]?a|oui|non|aucune?|néant|sans objet|tbd|todo|[-.]+)[.!]?$/iu;
  if(schema.required.some(k=>k!=='LIVE_CHECKS'&&placeholder.test(value[k].trim())))fail();
 }
 const lines=[];for(const k of fields){const v=value[k];const parts=Array.isArray(v)&&k!=='DECISION'?v:[v];if(!parts.length||parts.some(s=>typeof s!=='string'||/[\r\n\u0000-\u001f]/.test(s)))fail();if(parts.some(s=>!s.trim())&&!(k==='LIVE_CHECKS'&&value.DECISION==='IMPLEMENT'&&v===''))fail();if(parts.some(s=>/[\u007f-\u009f\u2028\u2029]/.test(s)))fail();const text=parts.map(s=>s.trim()).join('; ');if(!text&&!(k==='LIVE_CHECKS'&&value.DECISION==='IMPLEMENT'))fail();if(k==='LIVE_CHECKS'&&value.DECISION==='IMPLEMENT')continue;lines.push(k+': '+text);}
 return lines.join('\n');
}

// New copies prevent one request from changing the next one.
export function createMax2LocalPlanSchema(){
 const properties=Object.fromEntries(fields.map(key=>[key,{type:'string'}]));
 properties.DECISION.enum=['IMPLEMENT','VERIFY_EXISTING'];
 return {type:'object',properties,required:[...fields],additionalProperties:false};
}

// The signed light transport allows only messages and max_tokens. Send the
// field contract in the system message and enforce it on the receipt.
export function createMax2LocalPlanInstruction(){
 const schema=createMax2LocalPlanSchema();
 const shape=Object.fromEntries(schema.required.map(key=>[key,'']));
 return 'Return JSON only. Fill each string with 2-4 words, concrete actions. '+
  'DECISION must be '+schema.properties.DECISION.enum.join(' or ')+'. '+
  'FICHIERS must be one exact inspected path. For IMPLEMENT leave LIVE_CHECKS empty. '+
  'VERIFY_EXISTING requires objective-bound checks. No markdown, arrays or invented proof.\n'+
  JSON.stringify(shape);
}

// The local planner tends to copy the last inspected SHA into a trailing
// LIVE_CHECKS field. Keep the decision and evidence requirement adjacent.
// This fixed example never incorporates untrusted source or previous output.
export function createMax2FocusedPlanInstruction(){
 return "Plan in strict JSON. For a bug start with {\"DECISION\":\"IMPLEMENT\",\"LIVE_CHECKS\":\"\" and keep LIVE_CHECKS empty. Never put a SHA or None. VERIFY_EXISTING requires actual allowed checks. Use short French phrases like:\n"+
  "{\"DECISION\":\"IMPLEMENT\",\"LIVE_CHECKS\":\"\",\"FICHIERS\":\"src/sample.js\",\"CHANGEMENTS\":\"corriger le calcul\",\"REUTILISATION\":\"fonction existante\",\"TESTS\":\"cas limite\",\"RISQUES\":\"résultat incorrect\",\"ROLLBACK\":\"annuler le patch\",\"CRITERES_DE_FIN\":\"tests verts\"}";
}

// Fixed schema for implementation-only requests; never used for verification.
export function createMax2BoundedImplementSchema(){
 const schema=createMax2LocalPlanSchema();
 schema.properties.DECISION.enum=['IMPLEMENT'];
 schema.properties.LIVE_CHECKS.enum=[''];
 for(const key of schema.required){if(!['DECISION','FICHIERS','LIVE_CHECKS'].includes(key))schema.properties[key].maxLength=48;}
 return schema;
}
// Derive the mode from trusted job state, never from model-generated text.
export function max2PlanningSchemaMode(job,version){
 if(version!==5)return undefined;
 return job?.result_json?.verify_existing_rejection?.repair_required===true||job?.result_json?.max2_repair_revision ? 'implement-v1' : undefined;
}