// Verification only: the Worker never owns the independent signing key.
// No grant is consumed here, and successful verification cannot authorize a
// model call or release. A separate atomic admission boundary is required.
const ID = /^[A-Za-z0-9][A-Za-z0-9_-]{0,79}$/;
const HEX = /^[a-f0-9]{64}$/;
const MAX_BYTES = 16_384;
const MAX_LIFETIME_MS = 15 * 60 * 1000;
const DOMAIN = 'mel.module-lab.generation-admission.v1';
const encoder = new TextEncoder();
const fail = code => { throw Object.assign(new Error(code), { code, status: 409 }); };
const sha256 = async data => Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', data)),
  b => b.toString(16).padStart(2, '0')).join('');

function decodeBase64(value, max) {
  if (typeof value !== 'string' || value.length > max || !/^[A-Za-z0-9+/]+={0,2}$/.test(value) || value.length % 4)
    fail('MODULE_LAB_GRANT_ENCODING_INVALID');
  let raw;
  try { raw = atob(value); } catch { fail('MODULE_LAB_GRANT_ENCODING_INVALID'); }
  if (btoa(raw) !== value) fail('MODULE_LAB_GRANT_ENCODING_INVALID');
  return Uint8Array.from(raw, c => c.charCodeAt(0));
}

// Fixed-order domain-separated tuple; the signer must use exactly this wire
// protocol. No request fields are accepted as an authority or a trust root.
export function moduleLabAdmissionSigningBytes(grant) {
  return encoder.encode(JSON.stringify([DOMAIN, grant.grant_id, grant.key_sha256, grant.owner,
    grant.repository, grant.branch, grant.source_sha, grant.goal_sha256, grant.inspection_sha256,
    grant.execution_policy, grant.module_id, grant.test_plan_sha256, grant.issued_at, grant.expires_at]));
}

export async function moduleLabAdmissionRequestIdentity({ goal, inspection, executionPolicy }) {
  // Called only with the fresh receipt from the pinned source-read path.
  const records = inspection.evidence.map(({path,blob_sha,bytes}) => [path,blob_sha,bytes])
    .sort((a,b) => a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
  return {
    goal_sha256: await sha256(encoder.encode(goal)),
    inspection_sha256: await sha256(encoder.encode(JSON.stringify([
      'mel.module-lab.selected-files.v1', inspection.repository, inspection.branch,
      inspection.source_sha, inspection.scope, inspection.total_bytes, records
    ]))),
    execution_policy: executionPolicy,
  };
}

const GRANT_FIELDS = ['grant_id','key_sha256','owner','repository','branch','source_sha',
  'goal_sha256','inspection_sha256','execution_policy','module_id','test_plan_sha256','issued_at','expires_at'];
const sameKeys = (value, fields) => !!value && typeof value === 'object' && !Array.isArray(value) &&
  Object.keys(value).length === fields.length && fields.every(key => Object.hasOwn(value,key));

export function validateModuleLabGrantId(id) {
  if (typeof id !== 'string' || !ID.test(id)) fail('MODULE_LAB_GRANT_ID_INVALID');
}

/** Load independently signed generation-admission evidence from an explicit
 * server binding. No request can supply the record, key, clock or store.
 * The record is NOT an execution capability, and the loader does not mutate
 * the store. Only a separate replay-safe admission step may consume it.
 */
export async function verifyModuleLabAdmissionProof({ env, grantId, owner, goal, inspection, executionPolicy, signal } = {}) {
  validateModuleLabGrantId(grantId);
  signal?.throwIfAborted();
  const store = env?.MODULE_LAB_AUTHORIZATION_STORE;
  const publicKey = env?.MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI;
  if (typeof store?.get !== 'function' || !publicKey || !owner || owner !== env?.MELITURGOS_USER)
    fail('MODULE_LAB_GRANT_TRUST_NOT_CONFIGURED');
  if (inspection?.status !== 'COMPLETE' || inspection.scope !== 'SELECTED_FILES_ONLY' ||
      inspection.repository_wide !== false || inspection.semantic_review_performed !== false ||
      !Array.isArray(inspection.evidence) || !inspection.evidence.length)
    fail('MODULE_LAB_GRANT_INSPECTION_REQUIRED');
  const der = decodeBase64(publicKey, 512);
  let key;
  try { key = await crypto.subtle.importKey('spki', der, {name:'ECDSA',namedCurve:'P-256'}, false, ['verify']); }
  catch { fail('MODULE_LAB_GRANT_TRUST_KEY_INVALID'); }
  const keySha = await sha256(der);
  const object = await store.get('module-lab/admission/v1/' + grantId + '.json');
  signal?.throwIfAborted();
  if (!object) fail('MODULE_LAB_GRANT_NOT_FOUND');
  if (!Number.isSafeInteger(object.size) || object.size < 1 || object.size > MAX_BYTES || !object.body?.getReader)
    fail('MODULE_LAB_GRANT_SIZE_INVALID');
  const reader = object.body.getReader();
  const data = new Uint8Array(object.size);
  let offset = 0;
  try {
    while (true) {
      signal?.throwIfAborted();
      const {done,value} = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array) || offset + value.length > data.length)
        fail('MODULE_LAB_GRANT_SIZE_INVALID');
      data.set(value, offset);
      offset += value.length;
    }
  } finally { await reader.cancel().catch(() => {}); reader.releaseLock(); }
  if (offset !== data.length) fail('MODULE_LAB_GRANT_SIZE_INVALID');
  let envelope;
  try { envelope = JSON.parse(new TextDecoder('utf-8', {fatal:true}).decode(data)); }
  catch { fail('MODULE_LAB_GRANT_FORMAT_INVALID'); }
  const grant = envelope?.grant;
  if (!sameKeys(envelope, ['grant','signature']) || !sameKeys(grant, GRANT_FIELDS) ||
      !GRANT_FIELDS.every(field => field === 'issued_at' || field === 'expires_at' || typeof grant[field] === 'string') ||
      !ID.test(grant.module_id) || !HEX.test(grant.test_plan_sha256) ||
      !Number.isSafeInteger(grant.issued_at) || !Number.isSafeInteger(grant.expires_at))
    fail('MODULE_LAB_GRANT_FORMAT_INVALID');
  // Require exact canonical wire bytes, rejecting duplicates, ambiguous JSON
  // and alternate representations rather than silently normalizing them.
  const canonical = {grant:Object.fromEntries(GRANT_FIELDS.map(k=>[k,grant[k]])),signature:envelope.signature};
  const canonicalBytes = encoder.encode(JSON.stringify(canonical));
  if (canonicalBytes.length !== data.length || canonicalBytes.some((b,i)=>b!==data[i]))
    fail('MODULE_LAB_GRANT_FORMAT_INVALID');
  const {goal_sha256,inspection_sha256,execution_policy} =
    await moduleLabAdmissionRequestIdentity({goal,inspection,executionPolicy});
  if (grant.grant_id !== grantId || grant.key_sha256 !== keySha || grant.owner !== owner ||
      grant.repository !== inspection.repository || grant.branch !== inspection.branch ||
      grant.source_sha !== inspection.source_sha || grant.goal_sha256 !== goal_sha256 ||
      grant.inspection_sha256 !== inspection_sha256 || grant.execution_policy !== execution_policy)
    fail('MODULE_LAB_GRANT_SCOPE_MISMATCH');
  const signature = decodeBase64(envelope.signature, 100);
  if (signature.length !== 64 || !await crypto.subtle.verify({name:'ECDSA',hash:'SHA-256'}, key,
    signature, moduleLabAdmissionSigningBytes(grant))) fail('MODULE_LAB_GRANT_SIGNATURE_INVALID');
  signal?.throwIfAborted();
  const now = Date.now();
  if (grant.issued_at > now || grant.expires_at <= now ||
      grant.expires_at <= grant.issued_at || grant.expires_at - grant.issued_at > MAX_LIFETIME_MS)
    fail('MODULE_LAB_GRANT_TIME_INVALID');
  return {status:'VERIFIED_AWAITING_ATOMIC_ADMISSION', grant_id:grantId, key_sha256:keySha,
    source_sha:grant.source_sha, module_id:grant.module_id, test_plan_sha256:grant.test_plan_sha256,
    expires_at:grant.expires_at, proof_sha256:await sha256(data), signature_verified:true,
    grant_consumed:false, code_generation_allowed:false, activation_allowed:false};
}
