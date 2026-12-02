// VIA ONE — signed update manifest. Développé par Adrien Lopez.
// No downloading, installation, key generation or execution in this verifier.
const SCHEMA='via.one.update.v1';
const ID=/^[a-z][a-z0-9-]{1,63}$/;
const HEX=/^[a-f0-9]{64}$/;
const VERSION=/^(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})\.(0|[1-9]\d{0,7})$/;
const PLATFORMS=['windows-x64','windows-arm64','linux-x64','macos-x64','macos-arm64','service'];
const CHANNELS=['stable','lab'];
const MAX_AGE=7*24*60*60*1000;
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
const integer=n=>Number.isSafeInteger(n)&&n>=0;
const match=(v,re)=>typeof v==='string'&&re.test(v);
const exact=(v,ks)=>v&&typeof v==='object'&&!Array.isArray(v)&&Object.keys(v).length===ks.length&&ks.every(k=>Object.hasOwn(v,k));
const frozen=v=>Object.freeze(v);
const ascii=s=>Uint8Array.from(s,c=>c.charCodeAt(0));
const compare=(a,b)=>{const x=a.split('.').map(Number),y=b.split('.').map(Number);for(let i=0;i<3;i++)if(x[i]!==y[i])return x[i]-y[i];return 0;};
function fromHex(s,length){
 check(typeof s==='string'&&s.length===length*2&&/^[a-f0-9]+$/.test(s),'VIA_UPDATE_SIGNATURE_ENCODING');
 return Uint8Array.from(s.match(/../g),v=>parseInt(v,16));
}
export function normalizeUpdateManifest(m){
 check(exact(m,['schema','product','module_id','channel','platform','contract','version','sequence','issued_at','expires_at','key_id','artifact'])&&m.schema===SCHEMA&&m.product==='via-one'&&match(m.module_id,ID)&&CHANNELS.includes(m.channel)&&PLATFORMS.includes(m.platform)&&m.contract==='via.module.v1'&&match(m.version,VERSION)&&integer(m.sequence)&&m.sequence>0&&integer(m.issued_at)&&integer(m.expires_at)&&m.expires_at>m.issued_at&&m.expires_at-m.issued_at<=MAX_AGE&&match(m.key_id,ID),'VIA_UPDATE_MANIFEST_INVALID');
 const a=m.artifact;
 check(exact(a,['id','sha256','size','commit'])&&match(a.id,ID)&&match(a.sha256,HEX)&&integer(a.size)&&a.size>0&&a.size<=1073741824&&match(a.commit,/^[a-f0-9]{40}$/),'VIA_UPDATE_ARTIFACT_INVALID');
 return frozen({schema:SCHEMA,product:'via-one',module_id:m.module_id,channel:m.channel,platform:m.platform,contract:m.contract,version:m.version,sequence:m.sequence,issued_at:m.issued_at,expires_at:m.expires_at,key_id:m.key_id,artifact:frozen({id:a.id,sha256:a.sha256,size:a.size,commit:a.commit})});
}
export function canonicalUpdateBytes(input){
 return ascii('VIA-ONE-UPDATE-V1\n'+JSON.stringify(normalizeUpdateManifest(input)));
}
export function createUpdateVerifier({trustedKeys,subtle=globalThis.crypto?.subtle,now=()=>Date.now()}={}){
 check(Array.isArray(trustedKeys)&&trustedKeys.length>0&&subtle&&typeof subtle.importKey==='function'&&typeof subtle.verify==='function'&&typeof now==='function','VIA_UPDATE_TRUST_REQUIRED');
 const keys=new Map();
 for(const k of trustedKeys){
  check(exact(k,['id','channel','public_key'])&&match(k.id,ID)&&CHANNELS.includes(k.channel)&&!keys.has(k.id),'VIA_UPDATE_TRUST_INVALID');
  keys.set(k.id,{channel:k.channel,bytes:fromHex(k.public_key,32)});
 }
 const verified=new WeakSet();
 async function verifyEnvelope(envelope,policy){
  check(exact(envelope,['manifest','signature']),'VIA_UPDATE_ENVELOPE_INVALID');
  const m=normalizeUpdateManifest(envelope.manifest),sig=fromHex(envelope.signature,64),key=keys.get(m.key_id);
  check(key&&key.channel===m.channel,'VIA_UPDATE_KEY_UNTRUSTED');
  check(policy&&match(policy.module_id,ID)&&CHANNELS.includes(policy.channel)&&PLATFORMS.includes(policy.platform)&&policy.contract==='via.module.v1'&&integer(policy.highest_sequence)&&match(policy.minimum_version,VERSION),'VIA_UPDATE_POLICY_INVALID');
  check(m.module_id===policy.module_id&&m.channel===policy.channel&&m.platform===policy.platform&&m.contract===policy.contract,'VIA_UPDATE_TARGET_MISMATCH');
  const time=now();check(integer(time)&&m.issued_at<=time&&time<m.expires_at,'VIA_UPDATE_EXPIRED_OR_FUTURE');
  check(m.sequence>policy.highest_sequence&&compare(m.version,policy.minimum_version)>=0,'VIA_UPDATE_ROLLBACK_REJECTED');
  const publicKey=await subtle.importKey('raw',key.bytes,{name:'Ed25519'},false,['verify']);
  check(await subtle.verify({name:'Ed25519'},publicKey,sig,canonicalUpdateBytes(m)),'VIA_UPDATE_SIGNATURE_INVALID');
  const result=frozen({state:'manifest_verified',manifest:m,install_authorized:false,launchable:false});
  verified.add(result);return result;
 }
 async function verifyArtifact(ticket,source){
  check(verified.has(ticket),'VIA_UPDATE_TICKET_INVALID');
  const m=ticket.manifest,time=now();
  check(integer(time)&&time>=m.issued_at&&time<m.expires_at,'VIA_UPDATE_EXPIRED_OR_FUTURE');
  // The host hashes a private, immutable staged file using streaming SHA-256.
  // Never accept a digest supplied by the download server or manifest.
  check(source&&typeof source.inspect==='function','VIA_UPDATE_SOURCE_INVALID');
  const actual=await source.inspect();
  check(actual&&actual.size===m.artifact.size&&actual.sha256===m.artifact.sha256,'VIA_UPDATE_ARTIFACT_MISMATCH');
  const end=now();check(integer(end)&&end>=m.issued_at&&end<m.expires_at,'VIA_UPDATE_EXPIRED_OR_FUTURE');
  return frozen({state:'artifact_verified',manifest:m,install_authorized:false,launchable:false});
 }
 return frozen({verifyEnvelope,verifyArtifact});
}
