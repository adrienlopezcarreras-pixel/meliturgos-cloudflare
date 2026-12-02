// VIA ONE — bounded, verified package extraction. Développé par Adrien Lopez.
// V1 accepts only regular files in an uncompressed package; no archive commands.
import {createHash} from 'node:crypto';
import {mkdtemp,mkdir,lstat,realpath,open,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {normalizeReleaseTarget} from './release-manager.js';
import {openCheckpointSource} from './node-checkpoint-files.js';

const MAGIC='VIA-PKG1';
const MAX_HEADER=1024*1024,MAX_FILES=4096,MAX_SIZE=1073741824;
const HEX=/^[a-f0-9]{64}$/;
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
const exact=(o,keys)=>o&&typeof o==='object'&&!Array.isArray(o)&&Object.keys(o).length===keys.length&&keys.every(k=>Object.hasOwn(o,k));
function parts(path){
 check(typeof path==='string'&&path.length<=180,'VIA_PACKAGE_PATH_INVALID');
 const p=path.split('/');
 check(p.length<=12&&p.every(x=>/^[A-Za-z0-9][A-Za-z0-9._-]{0,79}$/.test(x)&&!/[^A-Za-z0-9._-]/.test(x)&&!x.endsWith('.')&&!/^(CON|PRN|AUX|NUL|COM[1-9]|LPT[1-9])(?:\.|$)/i.test(x)),'VIA_PACKAGE_PATH_INVALID');
 return p;
}
export function normalizePackageHeader(h){
 check(exact(h,['schema','entrypoint','files'])&&h.schema==='via.one.package.v1'&&Array.isArray(h.files)&&h.files.length>0&&h.files.length<=MAX_FILES,'VIA_PACKAGE_HEADER_INVALID');
 const names=new Map(),dirs=new Map(),files=[];let total=0;
 for(const f of h.files){
  check(exact(f,['path','size','sha256'])&&Number.isSafeInteger(f.size)&&f.size>=0&&typeof f.sha256==='string'&&HEX.test(f.sha256),'VIA_PACKAGE_FILE_INVALID');
  const p=parts(f.path),key=f.path.toLowerCase();
  check(!names.has(key)&&!dirs.has(key),'VIA_PACKAGE_PATH_COLLISION');
  for(let i=1;i<p.length;i++){
   const dir=p.slice(0,i).join('/'),k=dir.toLowerCase();
   check(!names.has(k)&&(!dirs.has(k)||dirs.get(k)===dir),'VIA_PACKAGE_PATH_COLLISION');
   dirs.set(k,dir);
  }
  names.set(key,f.path);total+=f.size;
  check(total<=MAX_SIZE,'VIA_PACKAGE_SIZE_INVALID');
  files.push({path:f.path,size:f.size,sha256:f.sha256});
 }
 parts(h.entrypoint);
 check(names.get(h.entrypoint.toLowerCase())===h.entrypoint,'VIA_PACKAGE_ENTRYPOINT_INVALID');
 return {schema:h.schema,entrypoint:h.entrypoint,files,total};
}
async function safeDirectory(path){
 try{await mkdir(path,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 const s=await lstat(path);
 check(s.isDirectory()&&!s.isSymbolicLink(),'VIA_PACKAGE_DIRECTORY_UNSAFE');
}
export async function createPackageExtractor({root,target,verifier,admit}={}){
 const t=normalizeReleaseTarget(target);
 check(typeof root==='string'&&root.length>0&&verifier&&typeof verifier.verifyEnvelope==='function'&&typeof verifier.verifyArtifact==='function'&&typeof admit==='function','VIA_PACKAGE_CONFIG_INVALID');
 const base=await realpath(resolve(root));
 check((await lstat(base)).isDirectory(),'VIA_PACKAGE_ROOT_INVALID');
 return Object.freeze({
  async extract(envelope,policy,sourcePath){
   const ticket=await verifier.verifyEnvelope(envelope,{...t,highest_sequence:policy?.highest_sequence,minimum_version:policy?.minimum_version});
   const m=ticket.manifest;
   check(await admit({target:t,action:'extract_package',manifest:m})===true,'VIA_PACKAGE_ADMISSION_DENIED');
   let source,stage,output,success=false,offset=0;
   const full=createHash('sha256');
   async function take(n){
    check(n>0&&offset+n<=source.size,'VIA_PACKAGE_TRUNCATED');
    const b=await source.read(offset,n);offset+=n;full.update(b);return b;
   }
   try{
    source=await openCheckpointSource(sourcePath);
    check(source.size===m.artifact.size&&source.size>=12,'VIA_PACKAGE_SIZE_INVALID');
    const prefix=Buffer.from(await take(12));
    check(prefix.subarray(0,8).toString('ascii')===MAGIC,'VIA_PACKAGE_MAGIC_INVALID');
    const n=prefix.readUInt32LE(8);
    check(n>0&&n<=MAX_HEADER,'VIA_PACKAGE_HEADER_SIZE_INVALID');
    let parsed;try{parsed=JSON.parse(new TextDecoder('utf-8',{fatal:true}).decode(await take(n)));}catch{throw Object.assign(Error('VIA_PACKAGE_HEADER_INVALID'),{code:'VIA_PACKAGE_HEADER_INVALID'});}
    const header=normalizePackageHeader(parsed);
    check(offset+header.total===source.size,'VIA_PACKAGE_SIZE_INVALID');
    let parent=base;
    for(const segment of [t.edition,t.module_id,t.channel,t.platform]){parent=join(parent,segment);await safeDirectory(parent);}
    stage=await mkdtemp(join(parent,'candidate-'));
    for(const file of header.files){
     const path=parts(file.path),leaf=path.pop();let dir=stage;
     for(const segment of path){dir=join(dir,segment);await safeDirectory(dir);}
     output=await open(join(dir,leaf),'wx',0o600);
     const hash=createHash('sha256');let written=0;
     while(written<file.size){
      const bytes=await take(Math.min(4194304,file.size-written));hash.update(bytes);let done=0;
      while(done<bytes.length){const r=await output.write(bytes,done,bytes.length-done,written+done);check(r.bytesWritten>0,'VIA_PACKAGE_WRITE_FAILED');done+=r.bytesWritten;}
      written+=done;
     }
     check(hash.digest('hex')===file.sha256,'VIA_PACKAGE_FILE_HASH_MISMATCH');
     await output.sync();await output.close();output=null;
    }
    await source.assertUnchanged();
    const actual={size:offset,sha256:full.digest('hex')};
    const verified=await verifier.verifyArtifact(ticket,{inspect:async()=>actual});
    check(verified.state==='artifact_verified'&&verified.manifest===m,'VIA_PACKAGE_ARTIFACT_UNVERIFIED');
    check(await admit({target:t,action:'complete_extraction',manifest:m})===true,'VIA_PACKAGE_ADMISSION_DENIED');
    // Candidate is private and not selected by the release journal here.
    success=true;
    return Object.freeze({state:'candidate_extracted',directory:stage,entrypoint:header.entrypoint,manifest:m,fileCount:header.files.length,execution_authorized:false,launchable:false});
   }finally{
    try{await output?.close();}finally{try{await source?.close();}finally{if(stage&&!success)await rm(stage,{recursive:true,force:true});}}
   }
  }
 });
}
