import { createHash, createHmac, timingSafeEqual } from 'node:crypto';

// Per-operation local approval for one signing operation. It is deliberately
// separate from general PowerShell execution: the approval authorizes one exact
// artifact SHA-256 with one pinned signer, expires quickly and is single use.
// The HMAC key must live outside the signing account (owner approval channel).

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
export function consumeApproval(approval, { artifactSha256, signerThumbprint, sourceSha, key, consumed, now = Date.now() }) {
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
