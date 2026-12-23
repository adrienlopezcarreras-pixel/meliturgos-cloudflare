// The pinned public key and allowed scope must come from an authenticated
// release channel, not from the artifact or its manifest.
import {createPublicKey, verify} from 'node:crypto';
import {validateMax2NativeTokenizerManifest} from './max2-native-tokenizer-manifest.js';

export class Max2NativeTokenizerTrustError extends Error {
 constructor(code, message, cause) {
  super(message, cause ? {cause} : undefined);
  this.name = 'Max2NativeTokenizerTrustError';
  this.code = code;
 }
}

const fail = (code, message, cause) => { throw new Max2NativeTokenizerTrustError(code, message, cause); };
const exactFields = (value, names) => value !== null && typeof value === 'object' &&
 !Array.isArray(value) && Object.keys(value).length === names.length &&
 names.every(name => Object.hasOwn(value, name));
const text = value => typeof value === 'string' && value === value.trim() &&
 value.length > 0 && value.length <= 512;

/**
 * Check an externally signed, canonical UTF-8 JSON trust record, then validate
 * the artifact. The signature is Ed25519 over the exact record bytes. The
 * caller is responsible for authenticating and protecting trustedPublicKey,
 * selecting an authorized scope and preventing later file substitution.
 * No executable is started and this function is not wired into production.
 */
export async function validateMax2TrustedTokenizerArtifact({
 recordBytes, signature, trustedPublicKey, requiredScope, now = Date.now,
 manifestPath, executablePath, dllPath,
} = {}) {
 if (!Buffer.isBuffer(recordBytes) || recordBytes.length === 0 || recordBytes.length > 16384 ||
     !Buffer.isBuffer(signature) || signature.length !== 64)
  fail('TRUST_RECORD_INPUT_INVALID', 'A bounded record and detached Ed25519 signature are required');
 if (typeof trustedPublicKey !== 'string' || !trustedPublicKey.startsWith('-----BEGIN PUBLIC KEY-----') ||
     trustedPublicKey.length > 4096 || !text(requiredScope) ||
     typeof now !== 'function')
  fail('TRUST_POLICY_INVALID', 'A pinned public key, scope and current time are required');
 const startedAt = now();
 if (!Number.isSafeInteger(startedAt) || startedAt <= 0)
  fail('TRUST_POLICY_INVALID', 'Current time is invalid');
 const bytes = Buffer.from(recordBytes);
 const sig = Buffer.from(signature);
 let key;
 try { key = createPublicKey(trustedPublicKey); }
 catch (error) { fail('TRUST_KEY_INVALID', 'Pinned public key is invalid', error); }
 if (key.asymmetricKeyType !== 'ed25519')
  fail('TRUST_KEY_INVALID', 'Pinned public key must be Ed25519');
 if (!verify(null, bytes, key, sig))
  fail('TRUST_SIGNATURE_INVALID', 'Trust record signature does not match the pinned public key');
 let record;
 try {
  const json = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
  record = JSON.parse(json);
  if (JSON.stringify(record) !== json) throw new Error('Non-canonical JSON');
 } catch (error) {
  fail('TRUST_RECORD_INVALID', 'Signed record must be canonical UTF-8 JSON', error);
 }
 if (!exactFields(record, ['schema','reference','qualification','notBefore','notAfter']) ||
     record.schema !== 'mel.max2.tokenizer-trust/v1' ||
     !Number.isSafeInteger(record.notBefore) || !Number.isSafeInteger(record.notAfter) ||
     record.notBefore <= 0 || record.notBefore >= record.notAfter)
  fail('TRUST_RECORD_INVALID', 'Signed record fields or validity interval are invalid');
 if (startedAt < record.notBefore || startedAt >= record.notAfter)
  fail('TRUST_RECORD_EXPIRED', 'Signed record is outside its validity interval');
 if (!text(record.qualification?.scope) || record.qualification.scope !== requiredScope)
  fail('TRUST_SCOPE_MISMATCH', 'Qualification scope is not authorized by the caller');
 const result = await validateMax2NativeTokenizerManifest({
  manifestPath,executablePath,dllPath,
  reference:record.reference,qualification:record.qualification,requireQualification:true,
 });
 const finishedAt = now();
 if (!Number.isSafeInteger(finishedAt) || finishedAt < startedAt ||
     finishedAt >= record.notAfter)
  fail('TRUST_RECORD_EXPIRED', 'Signed record expired or the clock changed during validation');
 return {...result,trust:'SIGNATURE_MATCHES_PINNED_KEY',
  trustNotBefore:record.notBefore,trustNotAfter:record.notAfter};
}
