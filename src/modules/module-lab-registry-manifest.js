import {verifyModuleLabReleaseEvidence} from './module-lab-release-evidence.js';

const fail=code=>{throw Object.assign(new Error('MODULE_LAB_MANIFEST_'+code),{code:'MODULE_LAB_MANIFEST_'+code,status:409});};
const enc=new TextEncoder();
const digest=async (bytes,algorithm='SHA-256')=>Array.from(new Uint8Array(await crypto.subtle.digest(algorithm,bytes)),b=>b.toString(16).padStart(2,'0')).join('');
const id=/^[a-z][a-z0-9-]{0,59}$/;
const version=/^(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})\.(0|[1-9][0-9]{0,8})$/;
const keys=(v,fs)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fs.length&&fs.every(k=>Object.hasOwn(v,k));

/** The release signer already signs the candidate digest, which binds every
 * reviewed candidate file's path and bytes. Use only a changed, reviewed
 * manifest, independently identified by that digest. No caller descriptor,
 * alternative path, capability lookup or generated default is accepted.
 */
export async function verifyModuleLabRegistryManifest({env,actor,grantId,reader,signal,fetchImpl=fetch}={}){
  const proof=await verifyModuleLabReleaseEvidence({env,actor,grantId,reader,signal,fetchImpl});
  if(!id.test(proof.module_id)||proof.registry_intent!=='REGISTER_ONLY')fail('SCOPE_INVALID');
  const path='src/modules/'+proof.module_id+'.registry.json';
  const matches=proof.candidate_files?.filter(f=>f.path===path)??[];
  if(matches.length!==1||matches[0].changed!==true)fail('REVIEWED_MANIFEST_REQUIRED');
  const item=matches[0];
  signal?.throwIfAborted();
  const file=await reader.read(path);
  signal?.throwIfAborted();
  if(file?.path!==path||file.repository!==proof.repository||file.branch!==proof.branch||
    reader.pinned_sha!==proof.candidate_sha||reader.content_ref!==proof.candidate_sha||
    file.source_ref!==proof.candidate_sha||file.partial===true||
    typeof file.content!=='string'||file.content.length>8192||file.sha!==item.blob_sha)fail('BLOB_INVALID');
  const bytes=enc.encode(file.content);
  if(bytes.length>8192||await digest(bytes)!==item.sha256||
    new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes)!==file.content)fail('BLOB_INVALID');
  const header=enc.encode('blob '+bytes.length+'\0'),blob=new Uint8Array(header.length+bytes.length);
  blob.set(header);blob.set(bytes,header.length);
  if(await digest(blob,'SHA-1')!==item.blob_sha)fail('BLOB_INVALID');
  let m;try{m=JSON.parse(file.content);}catch{fail('INVALID');}
  const skill='module.'+proof.module_id;
  if(!keys(m,['schema','module_id','skill_id','name','version','capabilities'])||
    m.schema!=='mel.module-lab.registry-manifest/v1'||m.module_id!==proof.module_id||m.skill_id!==skill||
    typeof m.name!=='string'||m.name.trim()!==m.name||!m.name.length||m.name.length>120||
    /[\p{Cc}\p{Cf}]/u.test(m.name)||typeof m.version!=='string'||!version.test(m.version)||
    !Array.isArray(m.capabilities)||!m.capabilities.length||m.capabilities.length>32||
    m.capabilities.some((c,i)=>typeof c!=='string'||c.length>150||!c.startsWith(skill+'.')||
      !/^[a-z][a-z0-9-]*(?:\.[a-z][a-z0-9-]*)+$/.test(c)||(i>0&&c<=m.capabilities[i-1])))fail('INVALID');
  const manifest={schema:m.schema,module_id:m.module_id,skill_id:m.skill_id,name:m.name,version:m.version,
    capabilities:[...m.capabilities]};
  if(JSON.stringify(manifest)!==file.content)fail('NON_CANONICAL');
  // No authorization is inferred from this read; the later production gate
  // must check the inert receipt and the current exact owner STOP fence.
  signal?.throwIfAborted();
  if(proof.expires_at<=Date.now()||env.MEL_DEPLOYED_GIT_SHA!==proof.candidate_sha)fail('STALE');
  return {...proof,status:'REGISTRY_MANIFEST_VERIFIED_AWAITING_PRODUCTION_GATE',manifest,manifest_path:path,
    manifest_blob_sha:item.blob_sha,manifest_sha256:item.sha256,
    registry_write_allowed:false,activation_allowed:false,release_allowed:false};
}
