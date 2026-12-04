// Node-only incremental JSON reader. No whole-file string. The resulting
// object is still materialized for existing restore APIs; resource limits are
// explicit and rejection is preferable to partial restoration.
import { createReadStream } from 'node:fs';
import { verifySnapshot } from '../../src/backup/backup-service.js';
import { digestCanonicalSnapshot } from './canonical-digest.mjs';
const fail=code=>{throw Object.assign(Error(code),{code});};
const defaults={maxBytes:4*1024**3,maxTokenChars:16*1024**2,maxDepth:128,maxNodes:8_000_000};
const ws=c=>c===' '||c==='\t'||c==='\r'||c==='\n';
const separator=c=>ws(c)||c===','||c===']'||c==='}'||c===':'||c==='['||c==='{';
export async function readBoundedSnapshotJson(filePath,limits={}){
 const bounds={...defaults,...limits};
 for(const k of Object.keys(defaults))if(!Number.isSafeInteger(bounds[k])||bounds[k]<1||bounds[k]>defaults[k])fail('ISOLATED_JSON_LIMIT_INVALID');
 const stack=[];let root,rootSet=false,nodes=0,mode='idle',parts=[],tokenLength=0,escaped=false,bytes=0;
 function addPart(part){
  tokenLength+=part.length;if(tokenLength>bounds.maxTokenChars)fail('ISOLATED_JSON_TOKEN_LIMIT');
  if(part.length)parts.push(part);
 }
 function parsedToken(){
  let value;try{value=JSON.parse(parts.join(''));}catch{fail('ISOLATED_JSON_INVALID');}
  parts=[];tokenLength=0;mode='idle';
  if(typeof value==='number'&&!Number.isFinite(value))fail('ISOLATED_JSON_NUMBER_INVALID');
  return value;
 }
 function count(){if(++nodes>bounds.maxNodes)fail('ISOLATED_JSON_NODE_LIMIT');}
 function put(value){
  count();
  const top=stack.at(-1);
  if(!top){if(rootSet)fail('ISOLATED_JSON_INVALID');rootSet=true;root=value;return;}
  if(top.type==='array'){
   if(!['valueOrEnd','value'].includes(top.state))fail('ISOLATED_JSON_INVALID');
   top.value.push(value);top.state='commaOrEnd';
  }else{
   if(top.state!=='value')fail('ISOLATED_JSON_INVALID');
   // defineProperty prevents __proto__ from mutating the object's prototype.
   Object.defineProperty(top.value,top.key,{value,enumerable:true,writable:true,configurable:true});
   top.key=null;top.state='commaOrEnd';
  }
 }
 function token(value,isString=false){
  const top=stack.at(-1);
  if(top?.type==='object'&&['keyOrEnd','key'].includes(top.state)){
   if(!isString||typeof value!=='string')fail('ISOLATED_JSON_INVALID');
   count();if(Object.hasOwn(top.value,value))fail('ISOLATED_JSON_DUPLICATE_KEY');
   top.key=value;top.state='colon';return;
  }
  put(value);
 }
 function punctuation(c){
  const top=stack.at(-1);
  if(c==='{'||c==='['){
   if(stack.length>=bounds.maxDepth)fail('ISOLATED_JSON_DEPTH_LIMIT');
   const value=c==='{'?{}:[];put(value);
   stack.push({type:c==='{'?'object':'array',value,state:c==='{'?'keyOrEnd':'valueOrEnd'});return;
  }
  if(!top)fail('ISOLATED_JSON_INVALID');
  if(c==='}'||c===']'){
   if(c==='}'?(top.type!=='object'||!['keyOrEnd','commaOrEnd'].includes(top.state)):(top.type!=='array'||!['valueOrEnd','commaOrEnd'].includes(top.state)))fail('ISOLATED_JSON_INVALID');
   stack.pop();return;
  }
  if(c===':'){if(top.type!=='object'||top.state!=='colon')fail('ISOLATED_JSON_INVALID');top.state='value';return;}
  if(c===','){if(top.state!=='commaOrEnd')fail('ISOLATED_JSON_INVALID');top.state=top.type==='object'?'key':'value';return;}
  fail('ISOLATED_JSON_INVALID');
 }
 function feed(text){
  let i=0;
  while(i<text.length){
   if(mode==='idle'){
    const c=text[i];
    if(ws(c)){i++;continue;}
    if('{}[],:'.includes(c)){punctuation(c);i++;continue;}
    if(c==='"'){mode='string';escaped=false;addPart(c);i++;continue;}
    if(!/[-0-9tfn]/.test(c))fail('ISOLATED_JSON_INVALID');
    mode='primitive';
   }
   if(mode==='string'){
    const start=i;let ended=false;
    while(i<text.length){
     const c=text[i++];
     if(escaped){escaped=false;continue;}
     if(c==='\\'){escaped=true;continue;}
     if(c==='"'){ended=true;break;}
    }
    addPart(text.slice(start,i));
    if(ended)token(parsedToken(),true);
   }else if(mode==='primitive'){
    const start=i;while(i<text.length&&!separator(text[i]))i++;
    addPart(text.slice(start,i));
    if(i<text.length){
     const value=parsedToken();
     if(value!==null&&!['number','boolean'].includes(typeof value))fail('ISOLATED_JSON_INVALID');
     token(value);
    }
   }
  }
 }
 const decoder=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true});
 function decode(chunk,stream){try{return decoder.decode(chunk,{stream});}catch{fail('ISOLATED_JSON_UTF8_INVALID');}}
 for await(const chunk of createReadStream(filePath,{highWaterMark:256*1024})){
  bytes+=chunk.length;if(bytes>bounds.maxBytes)fail('ISOLATED_JSON_SIZE_LIMIT');feed(decode(chunk,true));
 }
 feed(decode(undefined,false));
 if(mode==='primitive'){const value=parsedToken();if(value!==null&&!['number','boolean'].includes(typeof value))fail('ISOLATED_JSON_INVALID');token(value);}
 if(mode!=='idle'||stack.length||!rootSet)fail('ISOLATED_JSON_INVALID');
 return root;
}
// Call only within the authenticated-plaintext consumer. Independently
// validate the AAD binding and every V1 canonical digest before restore.
export async function readVerifiedBackupSnapshot(proof,limits){
 if(proof?.authenticated!==true||typeof proof.filePath!=='string'||!proof.aad)fail('ISOLATED_AUTHENTICATED_PLAINTEXT_REQUIRED');
 const snapshot=await readBoundedSnapshotJson(proof.filePath,limits);
 if(!snapshot||typeof snapshot!=='object'||Array.isArray(snapshot)||snapshot.id!==proof.aad.snapshot_id||
    snapshot.schema!==proof.aad.snapshot_schema||snapshot.integritySha256!==proof.aad.integrity_sha256)fail('ISOLATED_SNAPSHOT_AAD_MISMATCH');
 const integrity=await verifySnapshot(snapshot,{canonicalDigest:digestCanonicalSnapshot});
 if(!integrity?.ok)fail('ISOLATED_SNAPSHOT_INTEGRITY_FAILED');
 return {snapshot,integrity};
}
