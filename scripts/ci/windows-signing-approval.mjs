import { createHash, createHmac, timingSafeEqual, createPublicKey, sign, verify } from 'node:crypto';

// Per-operation local approval for one signing operation. It is deliberately
// separate from general PowerShell execution: the approval authorizes one exact
// artifact SHA-256 with one pinned signer, expires quickly and is single use.
// v1 HMAC is retained only for legacy ledger verification/tests; it cannot
// meet the independent-owner signing gate. v2 uses Ed25519 public verification.

const reject = code => { throw new Error(code); };
export const APPROVAL_SCHEMA = 'mel.windows-signing-approval.v1';
export const MAX_APPROVAL_TTL_MS = 10 * 60 * 1000;

const canonical = a => JSON.stringify([a.schema, a.artifact_sha256, a.signer_thumbprint, a.source_sha, a.nonce, a.issued_at, a.expires_at]);
const mac = (a, key) => createHmac('sha256', key).update(canonical(a)).digest('hex');
const assertKey = key => {
  if (!(key instanceof Uint8Array) || key.byteLength < 32) reject('SIGNING_APPROVAL_KEY_TOO_SHORT');
};

export function issueApproval({ artifactSha256, signerThumbprint, sourceSha, nonce, now = Date.now(), ttlMs = MAX_APPROVAL_TTL_MS }, key) {
  assertKey(key);
  if (ttlMs <= 0 || ttlMs > MAX_APPROVAL_TTL_MS) reject('SIGNING_APPROVAL_TTL_INVALID');
  const approval = {
    schema: APPROVAL_SCHEMA, artifact_sha256: artifactSha256, signer_thumbprint: signerThumbprint, source_sha: sourceSha,
    nonce, issued_at: new Date(now).toISOString(), expires_at: new Date(now + ttlMs).toISOString(),
  };
  assertShape(approval);
  return { ...approval, mac: mac(approval, key) };
}

function assertShape(a) {
  if (a?.schema !== APPROVAL_SCHEMA) reject('SIGNING_APPROVAL_SCHEMA');
  if (!/^[0-9a-f]{64}$/.test(a.artifact_sha256 || '')) reject('SIGNING_APPROVAL_ARTIFACT_INVALID');
  if (!/^[0-9A-F]{40}$/.test(a.signer_thumbprint || '')) reject('SIGNING_APPROVAL_SIGNER_INVALID');
  if (!/^[0-9a-f]{40}$/.test(a.source_sha || '')) reject('SIGNING_APPROVAL_SOURCE_INVALID');
  if (!/^[0-9a-f]{32,64}$/.test(a.nonce || '')) reject('SIGNING_APPROVAL_NONCE_INVALID');
}

/** `consumed` is a Set of nonces already used; the nonce is burned only on success. */
export function consumeApproval(approval, options) {
  if (options.ownerPublicKey !== undefined || options.ownerPublicKeySha256 !== undefined)
    return consumeOwnerApproval(approval, options);
  const { artifactSha256, signerThumbprint, sourceSha, key, consumed, now = Date.now() } = options;
  assertShape(approval);
  assertKey(key);
  if (typeof approval.mac !== 'string' || !/^[0-9a-f]{64}$/.test(approval.mac)) reject('SIGNING_APPROVAL_MAC_INVALID');
  const expected = Buffer.from(mac(approval, key), 'hex');
  const given = Buffer.from(approval.mac, 'hex');
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) reject('SIGNING_APPROVAL_MAC_INVALID');
  if (approval.artifact_sha256 !== artifactSha256) reject('SIGNING_APPROVAL_ARTIFACT_MISMATCH');
  if (approval.signer_thumbprint !== signerThumbprint) reject('SIGNING_APPROVAL_SIGNER_MISMATCH');
  if (approval.source_sha !== sourceSha) reject('SIGNING_APPROVAL_SOURCE_MISMATCH');
  const issued = Date.parse(approval.issued_at); const expires = Date.parse(approval.expires_at);
  if (!(issued <= now && now < expires) || expires - issued > MAX_APPROVAL_TTL_MS) reject('SIGNING_APPROVAL_EXPIRED');
  if (consumed.has(approval.nonce)) reject('SIGNING_APPROVAL_REPLAYED');
  consumed.add(approval.nonce);
  return createHash('sha256').update(canonical(approval)).digest('hex');
}

// v2 authorizes a particular operation, not merely the same stage manifest.
// Only a public Ed25519 key is supplied to the signing process; pinning it
// requires independently protected owner configuration outside this process.
export const OWNER_APPROVAL_SCHEMA = 'mel.windows-signing-owner-approval.v2';
const HEX64=/^[0-9a-f]{64}$/;
const modes=new Set(['ENGINE_ONLY','PRESERVE_SIGNED_ENGINE','VIA_INITIAL_ENGINE','ROTATE_ENGINE_ONLY','VIA_HOST_ONLY']);
const ownerFields=['schema','artifact_sha256','signer_thumbprint','source_sha','operation',
  'signed_engine_sha256','review_approval_sha256','owner_public_key_sha256','nonce','issued_at','expires_at'];
const ownerCanonical=a=>JSON.stringify(ownerFields.map(k=>a[k]));
// Exact publisher transition transcript; the verifier derives this digest
// from the separately checked old host, not from an unverified caller digest.
export function publisherRotationFingerprint({previousSignerThumbprint,previousHostSha256,signerThumbprint,artifactSha256,sourceSha}) {
  if([previousSignerThumbprint,previousHostSha256,signerThumbprint,artifactSha256,sourceSha].some(v=>typeof v!=='string')||
    previousSignerThumbprint.length!==40||signerThumbprint.length!==40||sourceSha.length!==40||
    previousHostSha256.length!==64||artifactSha256.length!==64||
    !/^[0-9A-F]{40}$/.test(previousSignerThumbprint)||
    !/^[0-9A-F]{40}$/.test(signerThumbprint||'')||previousSignerThumbprint===signerThumbprint||
    !HEX64.test(previousHostSha256||'')||!HEX64.test(artifactSha256||'')||!/^[0-9a-f]{40}$/.test(sourceSha||''))
    reject('SIGNING_APPROVAL_ROTATION_SCOPE_INVALID');
  return createHash('sha256').update(JSON.stringify(['mel.windows-publisher-rotation.v1',
    previousSignerThumbprint,previousHostSha256,signerThumbprint,artifactSha256,sourceSha])).digest('hex');
}
export function publicKeyFingerprint(publicKey) {
  if(publicKey?.type!=='public'||publicKey.asymmetricKeyType!=='ed25519')reject('SIGNING_APPROVAL_OWNER_KEY_INVALID');
  return createHash('sha256').update(publicKey.export({format:'der',type:'spki'})).digest('hex');
}
// This is an allowlist for one reviewed input, never a generic EXE capability.
// The digest covers the exact file name, bytes, 33 CLR resources and build identity.
export const VIA_HOST_STAGE_SHA256='3a94c3ca00499bece9e945bcdcd40a1f1dcaafe7cdb1df861b9473963c7c06a7';
const viaScope = Object.freeze({
  artifact_sha256: VIA_HOST_STAGE_SHA256,
  source_sha: 'fb6f59347b645c5c76ab8aea84071eb6d250ecd1',
  signed_engine_sha256: '28f3b170acee74c6ba0165a948c98662da98741d73da8ae3b419dcb0c88f413f',
  signer_thumbprint: 'A2F7896DFA10AFB78D3AC0854AA25AA80D4EDE00',
});

// The independent decision is authenticated by its separately administered
// digest. Its nonce is also the owner's ledger nonce: a reissued owner token
// cannot turn one review into two signing operations.
function assertViaHostReview(a,text) {
  if(typeof text!=='string'||Buffer.byteLength(text)>4096||
      createHash('sha256').update(text).digest('hex')!==a.review_approval_sha256)
    reject('SIGNING_APPROVAL_VIA_REVIEW_HASH');
  let r;
  try { r=JSON.parse(text); } catch { reject('SIGNING_APPROVAL_VIA_REVIEW_INVALID'); }
  const exact={
    schema:'via.one.host-only-review.v1',operation:'VIA_HOST_ONLY',via_version:'6.0.13',
    stage_manifest_sha256:a.artifact_sha256,source_sha:a.source_sha,
    host_sha256:'aacc894aab48f321bc071c8f7681b908aac268a39466d50dad6b45ebea981c79',
    signed_engine_sha256:a.signed_engine_sha256,signer_thumbprint:a.signer_thumbprint,
    owner_public_key_sha256:a.owner_public_key_sha256,nonce:a.nonce,
    independent_security_approved:true,source_provenance_approved:true,no_replay_approved:true,
    release_approved:false,activation_approved:false,
  };
  if(!r||Object.keys(r).length!==Object.keys(exact).length+3||
      Object.entries(exact).some(([k,v])=>r[k]!==v)||
      typeof r.review_reference!=='string'||!/^[-A-Za-z0-9._/#]{1,160}$/.test(r.review_reference)||
      JSON.stringify(r)!==text)
    reject('SIGNING_APPROVAL_VIA_REVIEW_INVALID');
  for(const key of ['issued_at','expires_at']){
    if(typeof r[key]!=='string'||!Number.isFinite(Date.parse(r[key]))||
       new Date(r[key]).toISOString()!==r[key])reject('SIGNING_APPROVAL_VIA_REVIEW_TIME');
  }
  if(Date.parse(a.issued_at)<Date.parse(r.issued_at)||Date.parse(a.expires_at)>Date.parse(r.expires_at))
    reject('SIGNING_APPROVAL_VIA_REVIEW_TIME');
}
function assertOwnerShape(a) {
  if(a?.schema!==OWNER_APPROVAL_SCHEMA)reject('SIGNING_APPROVAL_OWNER_SCHEMA_REQUIRED');
  // Require exact scalar fields, UTC timestamps, and a mode-specific payload.
  if(Object.keys(a).length!==ownerFields.length+1||ownerFields.some(k=>!Object.hasOwn(a,k)||typeof a[k]!=='string')||
    !Object.hasOwn(a,'signature')||typeof a.signature!=='string'||!/^[0-9a-f]{128}$/.test(a.signature))
    reject('SIGNING_APPROVAL_OWNER_SHAPE_INVALID');
  if(!HEX64.test(a.artifact_sha256)||!HEX64.test(a.owner_public_key_sha256)||
    !/^[0-9A-F]{40}$/.test(a.signer_thumbprint)||!/^[0-9a-f]{40}$/.test(a.source_sha)||
    !/^[0-9a-f]{32,64}$/.test(a.nonce)||!modes.has(a.operation))
    reject('SIGNING_APPROVAL_OWNER_SHAPE_INVALID');
  const host=a.operation==='VIA_HOST_ONLY';
  if(host&&Object.entries(viaScope).some(([k,v])=>a[k]!==v))
    reject('SIGNING_APPROVAL_VIA_SCOPE_INVALID');
  if((host||a.operation==='PRESERVE_SIGNED_ENGINE')?!HEX64.test(a.signed_engine_sha256):a.signed_engine_sha256!=='')
    reject('SIGNING_APPROVAL_OWNER_OPERATION_INVALID');
  if((host||['VIA_INITIAL_ENGINE','ROTATE_ENGINE_ONLY'].includes(a.operation))?!HEX64.test(a.review_approval_sha256):a.review_approval_sha256!=='')
    reject('SIGNING_APPROVAL_OWNER_OPERATION_INVALID');
  for(const field of ['issued_at','expires_at']){
    const millis=Date.parse(a[field]);
    if(!Number.isFinite(millis)||new Date(millis).toISOString()!==a[field])reject('SIGNING_APPROVAL_OWNER_SHAPE_INVALID');
  }
}
export function issueOwnerApproval({artifactSha256,signerThumbprint,sourceSha,operation,signedEngineSha256='',
  reviewApprovalSha256='',viaHostReview,nonce,now=Date.now(),ttlMs=MAX_APPROVAL_TTL_MS},privateKey) {
  if(privateKey?.type!=='private'||privateKey.asymmetricKeyType!=='ed25519')reject('SIGNING_APPROVAL_OWNER_KEY_INVALID');
  if(!Number.isSafeInteger(now)||!Number.isSafeInteger(ttlMs)||ttlMs<=0||ttlMs>MAX_APPROVAL_TTL_MS)
    reject('SIGNING_APPROVAL_TTL_INVALID');
  const approval={schema:OWNER_APPROVAL_SCHEMA,artifact_sha256:artifactSha256,signer_thumbprint:signerThumbprint,
    source_sha:sourceSha,operation,signed_engine_sha256:signedEngineSha256,review_approval_sha256:reviewApprovalSha256,
    owner_public_key_sha256:publicKeyFingerprint(createPublicKey(privateKey)),nonce,
    issued_at:new Date(now).toISOString(),expires_at:new Date(now+ttlMs).toISOString(),signature:'0'.repeat(128)};
  assertOwnerShape(approval);
  if(operation==='VIA_HOST_ONLY')assertViaHostReview(approval,viaHostReview);
  approval.signature=sign(null,Buffer.from(ownerCanonical(approval)),privateKey).toString('hex');
  return approval;
}
export function consumeOwnerApproval(a,{artifactSha256,signerThumbprint,sourceSha,operation,signedEngineSha256='',
  reviewApprovalSha256='',viaHostReview,ownerPublicKey,ownerPublicKeySha256,consumed,now=Date.now()}) {
  assertOwnerShape(a);
  const fingerprint=publicKeyFingerprint(ownerPublicKey);
  if(!HEX64.test(ownerPublicKeySha256||'')||fingerprint!==ownerPublicKeySha256||a.owner_public_key_sha256!==fingerprint)
    reject('SIGNING_APPROVAL_OWNER_PIN_MISMATCH');
  if(!verify(null,Buffer.from(ownerCanonical(a)),ownerPublicKey,Buffer.from(a.signature,'hex')))
    reject('SIGNING_APPROVAL_OWNER_SIGNATURE_INVALID');
  if(a.artifact_sha256!==artifactSha256)reject('SIGNING_APPROVAL_ARTIFACT_MISMATCH');
  if(a.signer_thumbprint!==signerThumbprint)reject('SIGNING_APPROVAL_SIGNER_MISMATCH');
  if(a.source_sha!==sourceSha)reject('SIGNING_APPROVAL_SOURCE_MISMATCH');
  if(a.operation!==operation||a.signed_engine_sha256!==signedEngineSha256||a.review_approval_sha256!==reviewApprovalSha256)
    reject('SIGNING_APPROVAL_OWNER_OPERATION_MISMATCH');
  if(operation==='VIA_HOST_ONLY')assertViaHostReview(a,viaHostReview);
  const issued=Date.parse(a.issued_at),expires=Date.parse(a.expires_at);
  if(!Number.isSafeInteger(now)||!(issued<=now&&now<expires)||expires-issued>MAX_APPROVAL_TTL_MS)
    reject('SIGNING_APPROVAL_EXPIRED');
  if(consumed.has(a.nonce))reject('SIGNING_APPROVAL_REPLAYED');
  consumed.add(a.nonce);
  return createHash('sha256').update(ownerCanonical(a)).digest('hex');
}
