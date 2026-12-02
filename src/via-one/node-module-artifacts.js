// VIA ONE — local verified module artifact store. Développé par Adrien Lopez.
// Trusted desktop host only. No extraction, network access or execution.
import {mkdir,lstat,realpath,mkdtemp,open,link,rm} from 'node:fs/promises';
import {join,resolve} from 'node:path';
import {normalizeReleaseTarget} from './release-manager.js';
import {normalizeUpdateManifest} from './update-verifier.js';
import {openCheckpointSource} from './node-checkpoint-files.js';
import {createStagedArtifactInspector} from './node-update-artifact.js';

const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
async function directory(path){
 try{await mkdir(path,{mode:0o700});}catch(e){if(e.code!=='EEXIST')throw e;}
 const s=await lstat(path);
 check(s.isDirectory()&&!s.isSymbolicLink(),'VIA_ARTIFACT_DIRECTORY_UNSAFE');
 return path;
}
async function inspectFile(path){
 const s=await lstat(path);
 check(s.isFile()&&!s.isSymbolicLink(),'VIA_ARTIFACT_FILE_UNSAFE');
 return createStagedArtifactInspector(path).inspect();
}
export async function createModuleArtifactStore({root,target,verifier,admit}={}){
 const t=normalizeReleaseTarget(target);
 check(typeof root==='string'&&root.length>0&&verifier&&typeof verifier.verifyEnvelope==='function'&&typeof verifier.verifyArtifact==='function'&&typeof admit==='function','VIA_ARTIFACT_CONFIG_INVALID');
 // Host must provision a trusted, private root with appropriate OS ACLs.
 const base=await realpath(resolve(root));
 check((await lstat(base)).isDirectory(),'VIA_ARTIFACT_ROOT_INVALID');
 async function location(m){
  const n=normalizeUpdateManifest(m);
  check(['module_id','channel','platform','contract'].every(k=>n[k]===t[k]),'VIA_ARTIFACT_TARGET_MISMATCH');
  let dir=base;
  for(const part of [t.edition,t.module_id,t.channel,t.platform])dir=await directory(join(dir,part));
  return {manifest:n,dir,path:join(dir,n.artifact.sha256+'.artifact')};
 }
 async function allow(action,m){check(await admit({target:t,action,manifest:m})===true,'VIA_ARTIFACT_ADMISSION_DENIED');}
 async function verifiedLocal(loc){
  const actual=await inspectFile(loc.path);
  check(actual.size===loc.manifest.artifact.size&&actual.sha256===loc.manifest.artifact.sha256,'VIA_ARTIFACT_LOCAL_MISMATCH');
  return actual;
 }
 return Object.freeze({
  async prepare(envelope,policy,sourcePath){
   // The anti-replay policy and input path must come from the trusted host.
   check(policy&&typeof sourcePath==='string'&&sourcePath.length>0,'VIA_ARTIFACT_INPUT_INVALID');
   const ticket=await verifier.verifyEnvelope(envelope,{...t,highest_sequence:policy.highest_sequence,minimum_version:policy.minimum_version});
   const m=ticket.manifest;
   await allow('prepare_artifact',m);
   const loc=await location(m);
   let staging,source,handle;
   try{
    source=await openCheckpointSource(sourcePath);
    check(source.size===m.artifact.size,'VIA_ARTIFACT_SIZE_MISMATCH');
    staging=await mkdtemp(join(loc.dir,'.via-artifact-'));
    const temp=join(staging,'payload.part');
    handle=await open(temp,'wx',0o600);
    for(let offset=0;offset<source.size;){
     const bytes=await source.read(offset,Math.min(4194304,source.size-offset));
     let done=0;
     while(done<bytes.length){
      const r=await handle.write(bytes,done,bytes.length-done,offset+done);
      check(r.bytesWritten>0,'VIA_ARTIFACT_WRITE_FAILED');done+=r.bytesWritten;
     }
     offset+=bytes.length;
    }
    await source.assertUnchanged();
    await handle.sync();await handle.close();handle=null;
    const verified=await verifier.verifyArtifact(ticket,{inspect:()=>inspectFile(temp)});
    check(verified.state==='artifact_verified'&&verified.manifest===m,'VIA_ARTIFACT_UNVERIFIED');
    await allow('publish_artifact',m);
    let reused=false;
    try{await link(temp,loc.path);}catch(e){if(e.code!=='EEXIST')throw e;reused=true;}
    // Existing content is never overwritten, even if it is corrupt.
    await verifiedLocal(loc);
    return Object.freeze({state:reused?'artifact_reused':'artifact_stored',manifest:m,execution_authorized:false,launchable:false});
   }finally{
    try{await handle?.close();}finally{try{await source?.close();}finally{if(staging)await rm(staging,{recursive:true,force:true});}}
   }
  },
  // Returns an inspector for release-manager.stage; not a launch capability.
  inspector(manifest){
   return Object.freeze({async inspect(){return verifiedLocal(await location(manifest));}});
  }
 });
}
