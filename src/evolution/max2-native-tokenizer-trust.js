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
const publicKeyPem = value => typeof value === 'string' &&
 value.startsWith('-----BEGIN PUBLIC KEY-----') && value.length <= 4096;
const qualificationDomain = Buffer.from('mel.max2.tokenizer-qualification/v2\0', 'utf8');

/**
 * Require separate release and qualification signatures over the canonical
 * record. The qualification signature has a distinct domain prefix. The
 * caller must authenticate both keys, establish organizational independence,
 * authorize the scope and prevent later file substitution. No executable is
 * started and this function is not wired into production.
 */
export async function validateMax2TrustedTokenizerArtifact({
 recordBytes, signature, trustedPublicKey, qualificationSignature, trustedQualificationPublicKey,
 requiredScope, now = Date.now,
 manifestPath, executablePath, dllPath,
} = {}) {
 if (!Buffer.isBuffer(recordBytes) || recordBytes.length === 0 || recordBytes.length > 16384 ||
     !Buffer.isBuffer(signature) || signature.length !== 64 ||
     !Buffer.isBuffer(qualificationSignature) || qualificationSignature.length !== 64)
  fail('TRUST_RECORD_INPUT_INVALID', 'A bounded record and two detached Ed25519 signatures are required');
 if (!publicKeyPem(trustedPublicKey) || !publicKeyPem(trustedQualificationPublicKey) || !text(requiredScope) ||
     typeof now !== 'function')
  fail('TRUST_POLICY_INVALID', 'Two pinned public keys, scope and current time are required');
 const startedAt = now();
 if (!Number.isSafeInteger(startedAt) || startedAt <= 0)
  fail('TRUST_POLICY_INVALID', 'Current time is invalid');
 const bytes = Buffer.from(recordBytes);
 const sig = Buffer.from(signature);
 const qualificationSig = Buffer.from(qualificationSignature);
 let key, qualificationKey;
 try {
  key = createPublicKey(trustedPublicKey);
  qualificationKey = createPublicKey(trustedQualificationPublicKey);
 }
 catch (error) { fail('TRUST_KEY_INVALID', 'Pinned public key is invalid', error); }
 if (key.asymmetricKeyType !== 'ed25519' || qualificationKey.asymmetricKeyType !== 'ed25519')
  fail('TRUST_KEY_INVALID', 'Pinned public keys must be Ed25519');
 if (key.export({type:'spki',format:'der'}).equals(qualificationKey.export({type:'spki',format:'der'})))
  fail('TRUST_KEYS_NOT_DISTINCT', 'Release and qualification keys must be distinct');
 if (!verify(null, bytes, key, sig))
  fail('TRUST_SIGNATURE_INVALID', 'Trust record signature does not match the pinned public key');
 if (!verify(null, Buffer.concat([qualificationDomain,bytes]), qualificationKey, qualificationSig))
  fail('QUALIFICATION_SIGNATURE_INVALID', 'Qualification signature does not match the pinned public key');
 let record;
 try {
  const json = new TextDecoder('utf-8', {fatal:true}).decode(bytes);
  record = JSON.parse(json);
  if (JSON.stringify(record) !== json) throw new Error('Non-canonical JSON');
 } catch (error) {
  fail('TRUST_RECORD_INVALID', 'Signed record must be canonical UTF-8 JSON', error);
 }
 if (!exactFields(record, ['schema','reference','qualification','manifestSha256','notBefore','notAfter']) ||
     record.schema !== 'mel.max2.tokenizer-trust/v2' ||
     typeof record.manifestSha256 !== 'string' || !/^[a-f0-9]{64}$/.test(record.manifestSha256) ||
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
  expectedManifestSha256:record.manifestSha256,
 });
 const finishedAt = now();
 if (!Number.isSafeInteger(finishedAt) || finishedAt < startedAt ||
     finishedAt >= record.notAfter)
  fail('TRUST_RECORD_EXPIRED', 'Signed record expired or the clock changed during validation');
 return {...result,trust:'SIGNATURES_MATCH_PINNED_KEYS',
  trustNotBefore:record.notBefore,trustNotAfter:record.notAfter};
}
