// Node-side artifact inspection only. The caller must authenticate the reference
// and qualification independently; neither is trusted merely because it exists.
import {createHash} from 'node:crypto';
import {open} from 'node:fs/promises';

const sha256 = value => typeof value === 'string' && /^[a-f0-9]{64}$/.test(value);
const sourceSha = value => typeof value === 'string' && /^[a-f0-9]{40}$/.test(value);
const runId = value => typeof value === 'string' && /^[1-9][0-9]{0,19}$/.test(value);
const tag = value => typeof value === 'string' && /^v[0-9]+\.[0-9]+\.[0-9]+$/.test(value);
const label = value => typeof value === 'string' && value.trim() === value && value.length > 0 && value.length <= 512;
const fields = (value, names) => value !== null && typeof value === 'object' &&
 !Array.isArray(value) && Object.keys(value).length === names.length &&
 names.every(name => Object.hasOwn(value, name));
const manifestFields = ['sourceSha','runId','ollamaTag','executableSha256','abiQualified','vocabularyOnlyQualified'];
const identityFields = ['sourceSha','runId','ollamaTag','executableSha256','dllSha256'];

export class Max2NativeTokenizerManifestError extends Error {
 constructor(code, message, cause) {
  super(message, cause ? {cause} : undefined);
  this.name = 'Max2NativeTokenizerManifestError';
  this.code = code;
 }
}

const fail = (code, message, cause) => { throw new Max2NativeTokenizerManifestError(code, message, cause); };
const validIdentity = value => sourceSha(value.sourceSha) && runId(value.runId) &&
 tag(value.ollamaTag) && sha256(value.executableSha256) && sha256(value.dllSha256);

function hasDuplicateKeys(json) {
 const keys = new Set();
 let depth = 0;
 for (let i = 0; i < json.length; i++) {
  if (json[i] === '{' || json[i] === '[') { depth++; continue; }
  if (json[i] === '}' || json[i] === ']') { depth--; continue; }
  if (json[i] !== '"') continue;
  const start = i++;
  while (i < json.length && json[i] !== '"') {
   if (json[i] === '\\') i++;
   i++;
  }
  if (depth !== 1 || !/^\s*:/.test(json.slice(i + 1))) continue;
  const key = JSON.parse(json.slice(start, i + 1));
  if (keys.has(key)) return true;
  keys.add(key);
 }
 return false;
}

async function openRegularFile(path, kind) {
 if (typeof path !== 'string' || !path.trim()) fail(`${kind}_PATH_INVALID`, `${kind} path is required`);
 let file;
 try {
  file = await open(path, 'r');
  if (!(await file.stat()).isFile()) fail(`${kind}_NOT_FILE`, `${kind} must be a regular file`);
  return file;
 } catch (error) {
  if (file) await file.close();
  if (error instanceof Max2NativeTokenizerManifestError) throw error;
  fail(`${kind}_READ_FAILED`, `Cannot read ${kind}`, error);
 }
}

async function readManifest(path, expectedHash) {
 const file = await openRegularFile(path, 'MANIFEST');
 try {
  const stat = await file.stat();
  if (stat.size > 16384) fail('MANIFEST_TOO_LARGE', 'Manifest exceeds 16384 bytes');
  const buffer = Buffer.alloc(16385);
  let length = 0;
  while (length < buffer.length) {
   const {bytesRead} = await file.read(buffer, length, buffer.length - length, null);
   if (!bytesRead) break;
   length += bytesRead;
  }
  if (length > 16384) fail('MANIFEST_TOO_LARGE', 'Manifest exceeds 16384 bytes');
  const bytes = buffer.subarray(0, length);
  if (expectedHash && createHash('sha256').update(bytes).digest('hex') !== expectedHash)
   fail('MANIFEST_HASH_MISMATCH', 'Manifest bytes differ from the trusted reference');
  let value;
  try {
   const json = new TextDecoder('utf-8', {fatal:true}).decode(bytes).replace(/^\uFEFF/, '');
   value = JSON.parse(json);
   if (hasDuplicateKeys(json)) fail('MANIFEST_INVALID', 'Manifest contains duplicate fields');
  } catch (error) {
   if (error instanceof Max2NativeTokenizerManifestError) throw error;
   fail('MANIFEST_JSON_INVALID', 'Manifest must contain valid UTF-8 JSON', error);
  }
  if (!fields(value, manifestFields) || !sourceSha(value.sourceSha) || !runId(value.runId) ||
      !tag(value.ollamaTag) || !sha256(value.executableSha256) ||
      typeof value.abiQualified !== 'boolean' || typeof value.vocabularyOnlyQualified !== 'boolean')
   fail('MANIFEST_INVALID', 'Manifest fields or formats are invalid');
  return value;
 } catch (error) {
  if (error instanceof Max2NativeTokenizerManifestError) throw error;
  fail('MANIFEST_READ_FAILED', 'Cannot read MANIFEST', error);
 } finally { await file.close(); }
}

async function hashFile(path, kind) {
 const file = await openRegularFile(path, kind);
 try {
  const hash = createHash('sha256');
  for await (const chunk of file.createReadStream({autoClose:false})) hash.update(chunk);
  return hash.digest('hex');
 } catch (error) {
  fail(`${kind}_READ_FAILED`, `Cannot read ${kind}`, error);
 } finally { await file.close(); }
}

/**
 * Validate against caller-authenticated reference and optional qualification.
 * The reference is an exact identityFields record. The optional qualification
 * has the same identity plus two true flags, scope and evidenceId. Qualification
 * applies only to its stated scope. No file is executed and no inference occurs.
 * The caller must independently verify the installed Ollama version, authorize
 * the evidence and required scope, and protect the reference from replacement.
 * A result is a snapshot, not protection against subsequent file replacement.
 */
export async function validateMax2NativeTokenizerManifest({
 manifestPath, executablePath, dllPath, reference, qualification, requireQualification = false, expectedManifestSha256,
} = {}) {
 if (!fields(reference, identityFields) || !validIdentity(reference))
  fail('TRUST_REFERENCE_INVALID', 'An independently trusted artifact and DLL reference is required');
 if (typeof requireQualification !== 'boolean')
  fail('QUALIFICATION_POLICY_INVALID', 'requireQualification must be a boolean');
 if (expectedManifestSha256 !== undefined && !sha256(expectedManifestSha256))
  fail('TRUST_REFERENCE_INVALID', 'Manifest hash must be a SHA-256 digest');
 reference = {...reference};
 if (qualification !== undefined && qualification !== null) qualification = {...qualification};
 const manifest = await readManifest(manifestPath, expectedManifestSha256);
 if (manifest.ollamaTag !== reference.ollamaTag)
  fail('OLLAMA_VERSION_MISMATCH', 'Ollama version differs from the trusted reference');
 if (manifest.sourceSha !== reference.sourceSha || manifest.runId !== reference.runId)
  fail('PROVENANCE_MISMATCH', 'Source SHA or run ID differs from the trusted reference');
 if (manifest.executableSha256 !== reference.executableSha256)
  fail('EXECUTABLE_REFERENCE_MISMATCH', 'Manifest executable hash differs from the trusted reference');
 const executableHash = await hashFile(executablePath, 'EXECUTABLE');
 if (executableHash !== reference.executableSha256)
  fail('EXECUTABLE_HASH_MISMATCH', 'Executable hash differs from the trusted reference');
 const dllHash = await hashFile(dllPath, 'DLL');
 if (dllHash !== reference.dllSha256)
  fail('DLL_HASH_MISMATCH', 'DLL hash differs from the trusted reference');

 let qualificationResult = {status:'UNQUALIFIED'};
 if (qualification !== undefined && qualification !== null) {
  if (!fields(qualification, [...identityFields,'abiQualified','vocabularyOnlyQualified','scope','evidenceId']) ||
      !validIdentity(qualification) || qualification.abiQualified !== true ||
      qualification.vocabularyOnlyQualified !== true || !label(qualification.scope) ||
      !label(qualification.evidenceId))
   fail('QUALIFICATION_INVALID', 'Trusted qualification must identify its evidence and scope');
  if (identityFields.some(key => qualification[key] !== reference[key]))
   fail('QUALIFICATION_IDENTITY_MISMATCH', 'Qualification does not match the artifact and DLL');
  qualificationResult = {status:'QUALIFIED_FOR_SCOPE',scope:qualification.scope,evidenceId:qualification.evidenceId};
 }
 if (qualificationResult.status === 'UNQUALIFIED' &&
     (requireQualification || manifest.abiQualified || manifest.vocabularyOnlyQualified))
  fail('QUALIFICATION_REQUIRED', 'Operational qualification is not independently demonstrated');
 return {
  integrity:'VERIFIED',provenance:'MATCHES_TRUSTED_REFERENCE',
  qualification:qualificationResult,
  identity:{...reference},
 };
}
