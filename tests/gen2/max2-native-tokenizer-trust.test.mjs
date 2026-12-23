import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash, generateKeyPairSync, sign} from 'node:crypto';
import {mkdtemp, rm, writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validateMax2TrustedTokenizerArtifact as validate} from '../../src/evolution/max2-native-tokenizer-trust.js';

const hash = value => createHash('sha256').update(value).digest('hex');
const keys = () => generateKeyPairSync('ed25519');
const pem = key => key.export({type:'spki',format:'pem'});

async function fixture(t) {
 const dir = await mkdtemp(join(tmpdir(), 'max2-trust-'));
 t.after(() => rm(dir, {recursive:true,force:true}));
 const manifestPath = join(dir, 'manifest.json');
 const executablePath = join(dir, 'probe.exe');
 const dllPath = join(dir, 'libllama.dll');
 const reference = {sourceSha:'a'.repeat(40),runId:'1234',ollamaTag:'v0.40.25',
  executableSha256:hash('exe'),dllSha256:hash('dll')};
 const manifest = {sourceSha:reference.sourceSha,runId:reference.runId,ollamaTag:reference.ollamaTag,
  executableSha256:reference.executableSha256,abiQualified:false,vocabularyOnlyQualified:false};
 const qualification = {...reference,abiQualified:true,vocabularyOnlyQualified:true,
  scope:'tested-single-prompt',evidenceId:'receipt-123'};
 const record = {schema:'mel.max2.tokenizer-trust/v1',reference,qualification,notBefore:1000,notAfter:2000};
 const key = keys();
 await Promise.all([writeFile(manifestPath,JSON.stringify(manifest)),writeFile(executablePath,'exe'),writeFile(dllPath,'dll')]);
 const signed = value => {
  const recordBytes = Buffer.from(JSON.stringify(value));
  return {recordBytes,signature:sign(null,recordBytes,key.privateKey)};
 };
 return {manifestPath,executablePath,dllPath,trustedPublicKey:pem(key.publicKey),
  requiredScope:'tested-single-prompt',now:()=>1500,record,signed,...signed(record)};
}

const rejects = (options, code) => assert.rejects(validate(options), error => {
 assert.equal(error.code,code);
 return true;
});

test('authenticated reference and scoped qualification verify actual files', async t => {
 const f = await fixture(t);
 const result = await validate(f);
 assert.equal(result.trust,'SIGNATURE_MATCHES_PINNED_KEY');
 assert.equal(result.integrity,'VERIFIED');
 assert.equal(result.qualification.status,'QUALIFIED_FOR_SCOPE');
 assert.equal(result.qualification.scope,f.requiredScope);
});

test('tampering or an untrusted key cannot authenticate a record', async t => {
 const f = await fixture(t);
 const changed = Buffer.from(f.recordBytes);
 changed[changed.length - 2] ^= 1;
 await rejects({...f,recordBytes:changed},'TRUST_SIGNATURE_INVALID');
 await rejects({...f,trustedPublicKey:pem(keys().publicKey)},'TRUST_SIGNATURE_INVALID');
 await rejects({...f,signature:Buffer.alloc(64)},'TRUST_SIGNATURE_INVALID');
});

test('trust anchor and detached signature are mandatory', async t => {
 const f = await fixture(t);
 await rejects({...f,trustedPublicKey:''},'TRUST_POLICY_INVALID');
 await rejects({...f,signature:Buffer.alloc(0)},'TRUST_RECORD_INPUT_INVALID');
 await rejects({...f,trustedPublicKey:'-----BEGIN PUBLIC KEY-----\ninvalid\n-----END PUBLIC KEY-----'},'TRUST_KEY_INVALID');
 const wrongKey = generateKeyPairSync('rsa',{modulusLength:2048});
 await rejects({...f,trustedPublicKey:pem(wrongKey.publicKey)},'TRUST_KEY_INVALID');
});

test('signed validity interval and exact scope are enforced', async t => {
 const f = await fixture(t);
 await rejects({...f,now:()=>999},'TRUST_RECORD_EXPIRED');
 await rejects({...f,now:()=>2000},'TRUST_RECORD_EXPIRED');
 await rejects({...f,requiredScope:'all-formats'},'TRUST_SCOPE_MISMATCH');
 await rejects({...f,...f.signed({...f.record,notAfter:1000})},'TRUST_RECORD_INVALID');
});

test('qualification expiring or clock moving backward during file checks is rejected', async t => {
 const f = await fixture(t);
 for (const end of [2000,1499]) {
  let calls = 0;
  await rejects({...f,now:()=>calls++ === 0 ? 1500 : end},'TRUST_RECORD_EXPIRED');
 }
});

test('signed evidence must be present and bound to the exact artifact and DLL', async t => {
 const f = await fixture(t);
 await rejects({...f,...f.signed({...f.record,qualification:null})},'TRUST_SCOPE_MISMATCH');
 const qualification = {...f.record.qualification,dllSha256:'b'.repeat(64)};
 await rejects({...f,...f.signed({...f.record,qualification})},'QUALIFICATION_IDENTITY_MISMATCH');
 await writeFile(f.executablePath,'replaced');
 await rejects(f,'EXECUTABLE_HASH_MISMATCH');
});

test('signed records reject duplicate fields and non-canonical JSON', async t => {
 const f = await fixture(t);
 const key = keys();
 const trustedPublicKey = pem(key.publicKey);
 for (const json of [
  JSON.stringify(f.record,null,2),
  JSON.stringify(f.record).replace('"notAfter":2000','"notAfter":2001,"notAfter":2000'),
 ]) {
  const recordBytes = Buffer.from(json);
  const signature = sign(null,recordBytes,key.privateKey);
  await rejects({...f,trustedPublicKey,recordBytes,signature},'TRUST_RECORD_INVALID');
 }
});
