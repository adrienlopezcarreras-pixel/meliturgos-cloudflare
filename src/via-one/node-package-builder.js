// VIA ONE — deterministic package producer. Développé par Adrien Lopez.
// Explicit allowlist from a trusted build directory; no automatic signing.
import {createHash} from 'node:crypto';
import {lstat,realpath,open} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {normalizePackageHeader} from './node-package-extractor.js';
import {createAtomicCheckpointSink} from './node-checkpoint-files.js';

const LIMIT=1073741824,BLOCK=4194304;
const check=(ok,code)=>{if(!ok)throw Object.assign(Error(code),{code});};
const same=(a,b)=>a.dev===b.dev&&a.ino===b.ino&&a.size===b.size&&a.mtimeNs===b.mtimeNs&&a.ctimeNs===b.ctimeNs;
async function safeFile(root,path){
 let current=root;
 const pieces=path.split('/');
 for(let i=0;i<pieces.length;i++){
  current=join(current,pieces[i]);
  const s=await lstat(current,{bigint:true});
  check(!s.isSymbolicLink()&&(i===pieces.length-1?s.isFile():s.isDirectory()),'VIA_PACK_SOURCE_UNSAFE');
 }
 return current;
}
async function scan(root,path,consume=async()=>{}){
 const source=await safeFile(root,path),before=await lstat(source,{bigint:true});
 const h=await open(source,'r');
 try{
  const s=await h.stat({bigint:true});
  check(s.isFile()&&same(before,s)&&s.size<=BigInt(LIMIT),'VIA_PACK_SOURCE_CHANGED');
  const hash=createHash('sha256');let offset=0;
  while(offset<Number(s.size)){
   const bytes=new Uint8Array(Math.min(BLOCK,Number(s.size)-offset));let done=0;
   while(done<bytes.length){
    const r=await h.read(bytes,done,bytes.length-done,offset+done);
    check(r.bytesRead>0,'VIA_PACK_SOURCE_CHANGED');done+=r.bytesRead;
   }
   hash.update(bytes);await consume(bytes);offset+=bytes.length;
  }
  check(same(s,await h.stat({bigint:true}))&&same(s,await lstat(source,{bigint:true})),'VIA_PACK_SOURCE_CHANGED');
  return {path,size:offset,sha256:hash.digest('hex')};
 }finally{await h.close();}
}
export async function buildViaPackage({root,files,entrypoint,destination,signal}={}){
 check(typeof root==='string'&&root.length>0&&typeof destination==='string'&&destination.length>0&&Array.isArray(files)&&files.length>0&&files.length<=4096,'VIA_PACK_INPUT_INVALID');
 // Validate every name before touching the filesystem.
 const sorted=[...files];
 check(sorted.every(x=>typeof x==='string'),'VIA_PACK_INPUT_INVALID');
 sorted.sort();
 const plan=normalizePackageHeader({schema:'via.one.package.v1',entrypoint,files:sorted.map(path=>({path,size:0,sha256:'0'.repeat(64)}))});
 const base=await realpath(resolve(root));
 check((await lstat(base)).isDirectory(),'VIA_PACK_SOURCE_UNSAFE');
 const abort=()=>check(!signal?.aborted,'VIA_PACK_CANCELLED');
 const entries=[];let total=0;
 for(const f of plan.files){
  abort();const item=await scan(base,f.path,async()=>abort());total+=item.size;
  check(total<=LIMIT,'VIA_PACK_SIZE_INVALID');entries.push(item);
 }
 const header={schema:plan.schema,entrypoint:plan.entrypoint,files:entries};
 normalizePackageHeader(header);
 const json=Buffer.from(JSON.stringify(header),'utf8'),prefix=Buffer.alloc(12);
 check(json.length<=1048576&&total+json.length+12<=LIMIT,'VIA_PACK_SIZE_INVALID');
 prefix.write('VIA-PKG1');prefix.writeUInt32LE(json.length,8);
 const sink=createAtomicCheckpointSink(destination),hash=createHash('sha256');
 let offset=0,committed=false;
 async function append(bytes){
  abort();await sink.write(offset,bytes);hash.update(bytes);offset+=bytes.length;
 }
 try{
  await sink.begin({size:total+json.length+12});
  await append(prefix);await append(json);
  for(const entry of entries){
   abort();const actual=await scan(base,entry.path,append);
   check(actual.size===entry.size&&actual.sha256===entry.sha256,'VIA_PACK_SOURCE_CHANGED');
  }
  abort();check(offset===total+json.length+12,'VIA_PACK_SIZE_INVALID');
  const digest=hash.digest('hex');await sink.commit();committed=true;
  return {state:'package_created_unsigned',size:offset,sha256:digest,fileCount:entries.length,entrypoint,execution_authorized:false};
 }finally{if(!committed)await sink.abort();}
}
