import { createHash } from 'node:crypto';

// Validates the evidence produced by scripts/windows-signing-qualify.ps1 and
// decides how an artifact may be described. It never signs and never trusts a
// receipt that is not bound to the exact source SHA and the pinned signer.

const reject = code => { throw new Error(code); };
const SHA1 = /^[0-9A-F]{40}$/;

export function validateSigningReceipt(receipt, { sourceSha, signerThumbprint, now = Date.now() } = {}) {
  if (receipt?.schema !== 'mel.windows-signing-qualification.v1') reject('SIGNING_RECEIPT_SCHEMA');
  if (!/^[0-9a-f]{40}$/.test(sourceSha || '') || receipt.source_sha !== sourceSha) reject('SIGNING_RECEIPT_SHA_MISMATCH');
  if (!SHA1.test(signerThumbprint || '') || receipt.signer?.thumbprint !== signerThumbprint) reject('SIGNING_RECEIPT_SIGNER_MISMATCH');
  const { signer, key, trust, host } = receipt;
  const from = Date.parse(signer.not_before_utc);
  const until = Date.parse(signer.not_after_utc);
  if (!(from <= now && now < until)) reject('SIGNING_CERTIFICATE_TIME_INVALID');
  if (signer.code_signing_eku !== true) reject('SIGNING_CODE_SIGNING_EKU_REQUIRED');
  if (key?.present !== true || key.export_policy !== 'None') reject('SIGNING_KEY_MUST_BE_NON_EXPORTABLE');
  if (key.provider !== 'Microsoft Software Key Storage Provider' && !/smart ?card|platform crypto|hsm|kms/i.test(String(key.provider))) {
    reject('SIGNING_KEY_PROVIDER_UNSECURE');
  }
  if (trust?.chain_valid_local !== true) reject('SIGNING_CHAIN_UNTRUSTED_LOCALLY');
  if (host?.elevated !== false) reject('SIGNING_HOST_MUST_NOT_BE_ELEVATED');
  return {
    ok: true,
    // A self-signed or unrevoked-checked local root is a local trust anchor,
    // never a public distribution identity.
    trust_level: signer.self_signed ? 'LOCAL_SELF_SIGNED' : 'CHAIN_TRUSTED',
    revocation_checked: trust.revocation_checked === true,
    local_operation_approval: receipt.local_operation_approval === 'QUALIFIED',
    account_isolation: receipt.account_isolation === 'QUALIFIED',
  };
}

/**
 * Describes what an artifact may be called. `signedReadback` is the verified
 * Authenticode result (status, signer thumbprint, artifact SHA-256).
 */
export function classifyArtifact({ receipt, signedReadback, sourceSha, signerThumbprint, expectedSha256, now }) {
  if (!signedReadback || signedReadback.status !== 'Valid' || signedReadback.signer_thumbprint !== signerThumbprint ||
      signedReadback.sha256 !== expectedSha256 || !/^[0-9a-f]{64}$/.test(expectedSha256 || '')) {
    return { label: 'UNSIGNED_OR_UNQUALIFIED', distributable_as_signed: false, reason: 'AUTHENTICODE_READBACK_MISSING_OR_MISMATCHED' };
  }
  let verdict;
  try { verdict = validateSigningReceipt(receipt, { sourceSha, signerThumbprint, now }); }
  catch (error) { return { label: 'UNSIGNED_OR_UNQUALIFIED', distributable_as_signed: false, reason: error.message }; }
  const approved = verdict.local_operation_approval && verdict.account_isolation;
  if (verdict.trust_level === 'LOCAL_SELF_SIGNED') {
    return { label: approved ? 'SIGNED_LOCAL_TRUST_ONLY' : 'SIGNED_PENDING_APPROVAL_QUALIFICATION', distributable_as_signed: false,
      reason: approved ? 'SELF_SIGNED_LOCAL_ONLY' : 'LOCAL_APPROVAL_OR_ISOLATION_NOT_QUALIFIED' };
  }
  return approved
    ? { label: 'SIGNED_QUALIFIED', distributable_as_signed: true, reason: null }
    : { label: 'SIGNED_PENDING_APPROVAL_QUALIFICATION', distributable_as_signed: false, reason: 'LOCAL_APPROVAL_OR_ISOLATION_NOT_QUALIFIED' };
}

export function receiptDigest(receipt) {
  return createHash('sha256').update(JSON.stringify(receipt)).digest('hex');
}
