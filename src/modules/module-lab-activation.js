import {ownerControlIdentity} from './module-lab-admission-reservation.js';
import {verifyModuleLabRegistryManifest} from './module-lab-registry-manifest.js';
import {exactInertReceipt,moduleLabCandidateInput} from './module-lab-production-registry.js';
import {restoreD1SkillRegistry} from '../evolution/d1-skill-registry-store.js';
import {SkillRegistry} from '../evolution/skill-registry.js';
import {CapabilityBus} from '../capabilities/capability-bus.js';

const fail=code=>{throw Object.assign(new Error('MODULE_LAB_ACTIVATION_'+code),{code:'MODULE_LAB_ACTIVATION_'+code,status:409});};
const enc=new TextEncoder(),hex=/^[a-f0-9]{64}$/;
const fields=['grant_id','key_sha256','owner','repository','module_id','candidate_sha','manifest_sha256',
  'release_proof_sha256','candidate_record_sha256','runtime_contracts_sha256','verified_version',
  'expected_active_version','owner_control_version','owner_control_sha256','intent','issued_at','expires_at'];
const domain='mel.module-lab.registry-activation.v1';
const digest=async b=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',b)),v=>v.toString(16).padStart(2,'0')).join('');
const bytes=v=>enc.encode(JSON.stringify(v));
const keys=(v,fs)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===fs.length&&fs.every(k=>Object.hasOwn(v,k));
function decode(v,max){
  if(typeof v!=='string'||v.length>max||v.length%4||!/^[A-Za-z0-9+/]+={0,2}$/.test(v))fail('ENCODING_INVALID');
  let raw;try{raw=atob(v);}catch{fail('ENCODING_INVALID');}
  if(btoa(raw)!==v)fail('ENCODING_INVALID');
  return Uint8Array.from(raw,c=>c.charCodeAt(0));
}
function checkTime(p){
  const now=Date.now();
  if(!Number.isSafeInteger(p.issued_at)||!Number.isSafeInteger(p.expires_at)||p.issued_at>now||
    p.expires_at<=now||p.expires_at-p.issued_at>15*60*1000)fail('TIME_INVALID');
}
export function moduleLabActivationSigningBytes(p){return bytes([domain,...fields.map(k=>p[k])]);}
function stable(v){
  if(v===null||typeof v==='string'||typeof v==='boolean'||(typeof v==='number'&&Number.isFinite(v)))return v;
  if(Array.isArray(v))return v.map(stable);
  if(!v||typeof v!=='object'||![Object.prototype,null].includes(Object.getPrototypeOf(v)))fail('CONTRACT_INVALID');
  return Object.fromEntries(Object.keys(v).sort().map(k=>[k,stable(v[k])]));
}
const canonical=v=>JSON.stringify(stable(v));
const hashObject=v=>digest(enc.encode(canonical(v)));
async function runtimeContracts(bus,manifest){
  if(!(bus instanceof CapabilityBus))fail('RUNTIME_BUS_REQUIRED');
  const records=[],handlers=[];
  for(const id of manifest.capabilities){
    let record,contract;try{record=bus.describe(id);contract=bus.contract(id);}catch{fail('RUNTIME_CAPABILITY_MISSING');}
    const handler=bus.records.get(id)?.execute;
    if(record.id!==id||record.enabled!==true||record.health!=='HEALTHY'||record.version!==manifest.version||
      contract.valid!==true||contract.handler_registered!==true||typeof handler!=='function')fail('RUNTIME_CAPABILITY_UNAVAILABLE');
    records.push(record);handlers.push(handler);
  }
  return {sha256:await hashObject(records),handlers};
}
async function loadAuthorization(store,grantId,signal){
  signal?.throwIfAborted();
  const o=await store.get('module-lab/activation/v1/'+grantId+'.json');
  signal?.throwIfAborted();
  if(!o||!Number.isSafeInteger(o.size)||o.size<1||o.size>16384||!o.body?.getReader)fail('RECORD_INVALID');
  const data=new Uint8Array(o.size),reader=o.body.getReader();let offset=0,chunks=0;
  try{
    while(true){
      signal?.throwIfAborted();
      const {done,value}=await reader.read();
      if(done)break;
      if(!(value instanceof Uint8Array)||!value.length||offset+value.length>data.length||++chunks>2048)fail('RECORD_INVALID');
      data.set(value,offset);offset+=value.length;
    }
  }finally{await reader.cancel().catch(()=>{});reader.releaseLock();}
  if(offset!==data.length)fail('RECORD_INVALID');
  let envelope;try{envelope=JSON.parse(new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(data));}catch{fail('RECORD_INVALID');}
  const p=envelope?.proof;
  if(!keys(envelope,['proof','signature'])||!keys(p,fields))fail('SCOPE_MISMATCH');
  const normalized=Object.fromEntries(fields.map(k=>[k,p[k]]));
  const canonicalBytes=bytes({proof:normalized,signature:envelope.signature});
  if(data.length!==canonicalBytes.length||!data.every((b,i)=>b===canonicalBytes[i]))fail('NON_CANONICAL');
  return {p,signature:envelope.signature,sha256:await digest(data)};
}

// All upstream evidence and the final authorization depend on the same
// configuration root. A change after any asynchronous proof read invalidates
// the prepared context, even when the last activation signature is unchanged.
const trustFields=['DB','MODULE_LAB_ADMISSION_DB','MELITURGOS_USER','MEL_DEPLOYED_GIT_SHA','MEL_SKILL_REGISTRY_KEY',
  'MODULE_LAB_REGISTRY_ADMISSION_ENABLED','MODULE_LAB_PRODUCTION_REGISTRY_ENABLED','MODULE_LAB_ACTIVATION_ENABLED',
  'MODULE_LAB_AUTHORIZATION_STORE','MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI',
  'MODULE_LAB_QUALIFICATION_STORE','MODULE_LAB_QUALIFICATION_PUBLIC_KEY_SPKI',
  'MODULE_LAB_RELEASE_STORE','MODULE_LAB_RELEASE_PUBLIC_KEY_SPKI',
  'MODULE_LAB_RELEASE_REPOSITORY','MODULE_LAB_RELEASE_GITHUB_TOKEN',
  'MODULE_LAB_ACTIVATION_STORE','MODULE_LAB_ACTIVATION_PUBLIC_KEY_SPKI'];
const captureTrust=env=>trustFields.map(k=>[k,env[k]]);
function requireCurrentTrust(env,trust){
  if(trust.some(([k,v])=>env[k]!==v))fail('PROOF_STALE');
}

/** Private candidate verification context. No caller-supplied receipt,
 * version, contracts or active pointer is accepted. No handler executes.
 */
async function prepare({env,actor,grantId,reader,bus,signal,fetchImpl=fetch}={}){
  const db=env?.DB,ledger=env?.MODULE_LAB_ADMISSION_DB,store=env?.MODULE_LAB_ACTIVATION_STORE;
  if(env?.MODULE_LAB_ACTIVATION_ENABLED!=='true'||env?.MODULE_LAB_PRODUCTION_REGISTRY_ENABLED!=='true'||
    env?.MODULE_LAB_REGISTRY_ADMISSION_ENABLED!=='true'||(env.MEL_SKILL_REGISTRY_KEY!==undefined&&env.MEL_SKILL_REGISTRY_KEY!=='system')||
    typeof db?.prepare!=='function'||typeof ledger?.prepare!=='function'||db===ledger||
    typeof store?.get!=='function'||[env.MODULE_LAB_AUTHORIZATION_STORE,env.MODULE_LAB_QUALIFICATION_STORE,
      env.MODULE_LAB_RELEASE_STORE].includes(store)||!env.MODULE_LAB_ACTIVATION_PUBLIC_KEY_SPKI)fail('NOT_CONFIGURED');
  if(!actor||actor!==env.MELITURGOS_USER)fail('OWNER_REQUIRED');
  const trust=captureTrust(env);
  signal?.throwIfAborted();
  const before=await ownerControlIdentity(db,{includeExact:true});
  const proof=await verifyModuleLabRegistryManifest({env,actor,grantId,reader,signal,fetchImpl});
  const der=decode(env.MODULE_LAB_ACTIVATION_PUBLIC_KEY_SPKI,512),keySha=await digest(der);
  const prior=[proof.admission_key_sha256,proof.qualification_key_sha256,proof.release_key_sha256,
    await digest(decode(env.MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI,512))];
  if(!prior.every(x=>typeof x==='string'&&hex.test(x))||prior.includes(keySha))fail('KEY_NOT_INDEPENDENT');
  const current=await ownerControlIdentity(db,{includeExact:true});
  if(current.sha256!==before.sha256||current.version!==before.version)fail('OWNER_CONTROL_CHANGED');
  const receipt=await exactInertReceipt(ledger,proof,current);
  const registry=await restoreD1SkillRegistry(db,{registryKey:'system'}),m=proof.manifest;
  let candidate;try{candidate=registry.resolve(m.skill_id,m.version);}catch{fail('CANDIDATE_REQUIRED');}
  const expected=new SkillRegistry().register(moduleLabCandidateInput(proof));
  if(canonical({...candidate,sequence:1})!==canonical(expected))fail('CANDIDATE_MISMATCH');
  const runtime=await runtimeContracts(bus,m);
  const verifiedVersion=m.version+'-verified';
  const active=registry.exportSnapshot().active[m.skill_id]??null;
  if(registry.history(m.skill_id).some(r=>r.version===verifiedVersion||r.metadata?.activation_grant_id===grantId)||
    registry.list().some(r=>r.metadata?.activation_grant_id===grantId))fail('REPLAY_OR_VERSION_CONFLICT');
  if(active!==null){
    const previous=registry.resolve(m.skill_id,active);
    if(previous.metadata?.source!=='module-release'||previous.metadata?.module_id!==m.module_id||
      previous.metadata?.repository!==proof.repository||!hex.test(previous.metadata?.activation_proof_sha256??''))
      fail('PREVIOUS_ACTIVE_UNQUALIFIED');
  }
  const scope={grant_id:grantId,key_sha256:keySha,owner:actor,repository:proof.repository,module_id:m.module_id,
    candidate_sha:proof.candidate_sha,manifest_sha256:proof.manifest_sha256,release_proof_sha256:proof.release_proof_sha256,
    candidate_record_sha256:await hashObject(candidate),runtime_contracts_sha256:runtime.sha256,
    verified_version:verifiedVersion,expected_active_version:active,owner_control_version:current.version,
    owner_control_sha256:current.sha256,intent:'VERIFY_AND_ACTIVATE'};
  requireCurrentTrust(env,trust);
  return {db,ledger,store,der,registry,proof,candidate,current,receipt,runtime,scope,trust};
}

/** Signing inspection only. The scope is not a grant. The caller must obtain
 * an independently signed short-lived authorization for those exact facts.
 */
export async function inspectModuleLabActivationContext(options){
  const context=await prepare(options);
  return {status:'AWAITING_INDEPENDENT_ACTIVATION_SIGNATURE',scope:context.scope,
    expires_at:Math.min(context.proof.expires_at,context.receipt.expires_at),activation_allowed:false};
}

/** The one permitted effect is a verified immutable version and its active
 * registry pointer, atomically in the production snapshot. No code, model,
 * deployment or capability invocation occurs. No public capability is wired.
 */
export async function activateModuleLabProductionCandidate(options={}){
  const {env,grantId,bus,signal}=options;
  const c=await prepare(options);
  const authorization=await loadAuthorization(c.store,grantId,signal),p=authorization.p;
  if(Object.keys(c.scope).some(k=>p[k]!==c.scope[k]))fail('SCOPE_MISMATCH');
  checkTime(p);
  let key;try{key=await crypto.subtle.importKey('spki',c.der,{name:'ECDSA',namedCurve:'P-256'},false,['verify']);}catch{fail('KEY_INVALID');}
  const sig=decode(authorization.signature,100);
  if(sig.length!==64||!await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'},key,sig,moduleLabActivationSigningBytes(p)))fail('SIGNATURE_INVALID');
  const m=c.proof.manifest;
  const record=c.registry.register({skillId:m.skill_id,name:m.name,version:c.scope.verified_version,
    capabilities:m.capabilities,state:'verified',evidence:[{id:'release-gate:independent-activation',status:'verified',
      activation_proof_sha256:authorization.sha256,candidate_record_sha256:c.scope.candidate_record_sha256}],
    metadata:{...c.candidate.metadata,source:'module-release',candidate_version:m.version,
      activation_grant_id:grantId,activation_proof_sha256:authorization.sha256,
      runtime_contracts_sha256:c.scope.runtime_contracts_sha256,activation_authorized_at_commit:true,activation_allowed:false}});
  const activation=c.registry.activate(m.skill_id,record.version);
  if(activation.previous!==c.scope.expected_active_version||activation.active!==c.scope.verified_version)fail('ACTIVE_POINTER_CHANGED');
  const latestReceipt=await exactInertReceipt(c.ledger,c.proof,c.current);
  if(canonical(latestReceipt)!==canonical(c.receipt))fail('INERT_RECEIPT_CHANGED');
  const latest=await loadAuthorization(c.store,grantId,signal);
  if(latest.sha256!==authorization.sha256)fail('AUTHORIZATION_CHANGED');
  const runtime=await runtimeContracts(bus,m);
  if(runtime.sha256!==c.runtime.sha256||runtime.handlers.some((h,i)=>h!==c.runtime.handlers[i]))fail('RUNTIME_CONTRACT_CHANGED');
  const final=await ownerControlIdentity(c.db,{includeExact:true});
  if(final.version!==c.current.version||final.sha256!==c.current.sha256)fail('OWNER_CONTROL_CHANGED');
  signal?.throwIfAborted();checkTime(p);
  const expires=Math.min(p.expires_at,c.proof.expires_at,c.receipt.expires_at);
  if(expires<=Date.now()||env.MEL_DEPLOYED_GIT_SHA!==c.proof.candidate_sha||
    env.MODULE_LAB_ACTIVATION_ENABLED!=='true'||env.MODULE_LAB_PRODUCTION_REGISTRY_ENABLED!=='true'||
    env.MODULE_LAB_REGISTRY_ADMISSION_ENABLED!=='true'||env.MODULE_LAB_ACTIVATION_STORE!==c.store||
    await digest(decode(env.MODULE_LAB_ACTIVATION_PUBLIC_KEY_SPKI,512))!==c.scope.key_sha256)fail('PROOF_STALE');
  signal?.throwIfAborted();
  // No asynchronous gap between this full trust comparison and entry to the
  // existing SQL owner-control/expiry fence. No cross-store atomicity asserted.
  requireCurrentTrust(env,c.trust);
  await c.registry.store.save(c.registry.exportSnapshot(),{moduleLabFence:{exact:final.exact,expires_at:expires}});
  return {status:'MODULE_LAB_REGISTRY_VERSION_ACTIVATED',skill_id:m.skill_id,version:record.version,
    previous:activation.previous,activation_proof_sha256:authorization.sha256,registry_activation_confirmed:true,
    capability_dispatched:false,deployment_performed:false};
}
