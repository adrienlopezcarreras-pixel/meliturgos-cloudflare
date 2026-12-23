import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, rm, writeFile, unlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {validateMax2NativeTokenizerManifest as validate} from '../../src/evolution/max2-native-tokenizer-manifest.js';

const hash = data => createHash('sha256').update(data).digest('hex');

async function fixture(t) {
 const dir = await mkdtemp(join(tmpdir(), 'max2-manifest-'));
 t.after(() => rm(dir, {recursive:true,force:true}));
 const manifestPath = join(dir, 'manifest.json');
 const executablePath = join(dir, 'probe.exe');
 const dllPath = join(dir, 'libllama.dll');
 const reference = {
  sourceSha:'a'.repeat(40),runId:'51409053895',ollamaTag:'v0.40.25',
  executableSha256:hash('probe'),dllSha256:hash('dll'),
 };
 const manifest = {
  sourceSha:reference.sourceSha,runId:reference.runId,ollamaTag:reference.ollamaTag,
  executableSha256:reference.executableSha256,abiQualified:false,vocabularyOnlyQualified:false,
 };
 const qualification = {
  ...reference,abiQualified:true,vocabularyOnlyQualified:true,
  scope:'two tested prompts only',evidenceId:'receipt-123',
 };
 await Promise.all([
  writeFile(manifestPath, JSON.stringify(manifest)),writeFile(executablePath, 'probe'),writeFile(dllPath, 'dll'),
 ]);
 return {manifestPath,executablePath,dllPath,reference,manifest,qualification};
}

const rejects = (options, code) => assert.rejects(validate(options), error => {
 assert.equal(error.code, code);
 assert.ok(error.message);
 return true;
});

test('valid workflow manifest is verified but remains unqualified', async t => {
 const f = await fixture(t);
 const result = await validate({...f,qualification:undefined});
 assert.equal(result.integrity, 'VERIFIED');
 assert.equal(result.provenance, 'MATCHES_TRUSTED_REFERENCE');
 assert.deepEqual(result.qualification, {status:'UNQUALIFIED'});
 assert.deepEqual(result.identity, f.reference);
});

test('independent evidence qualifies only its stated scope', async t => {
 const f = await fixture(t);
 const result = await validate({...f,requireQualification:true});
 assert.deepEqual(result.qualification, {
  status:'QUALIFIED_FOR_SCOPE',scope:'two tested prompts only',evidenceId:'receipt-123',
 });
});

test('missing manifest and invalid JSON are explicit failures', async t => {
 const f = await fixture(t);
 await unlink(f.manifestPath);
 await rejects(f, 'MANIFEST_READ_FAILED');
 await writeFile(f.manifestPath, '{invalid');
 await rejects(f, 'MANIFEST_JSON_INVALID');
 await writeFile(f.manifestPath, Buffer.from([0xff]));
 await rejects(f, 'MANIFEST_JSON_INVALID');
});

test('manifest accepts PowerShell UTF-8 BOM but rejects duplicate, extra and missing fields', async t => {
 const f = await fixture(t);
 await writeFile(f.manifestPath, '\ufeff' + JSON.stringify(f.manifest));
 assert.equal((await validate(f)).integrity, 'VERIFIED');
 await writeFile(f.manifestPath, JSON.stringify({...f.manifest,unknown:true}));
 await rejects(f, 'MANIFEST_INVALID');
 const {runId, ...missing} = f.manifest;
 await writeFile(f.manifestPath, JSON.stringify(missing));
 await rejects(f, 'MANIFEST_INVALID');
 await writeFile(f.manifestPath, JSON.stringify(f.manifest).replace('"runId":', '"runId":"1","runId":'));
 await rejects(f, 'MANIFEST_INVALID');
});

test('malformed hashes, source SHA and field types are rejected', async t => {
 const f = await fixture(t);
 for (const change of [
  {executableSha256:'A'.repeat(64)}, {sourceSha:'g'.repeat(40)}, {runId:123},
  {abiQualified:'false'}, {ollamaTag:'0.40.25'},
 ]) {
  await writeFile(f.manifestPath, JSON.stringify({...f.manifest,...change}));
  await rejects(f, 'MANIFEST_INVALID');
 }
});

test('missing and altered executable are rejected', async t => {
 const f = await fixture(t);
 await unlink(f.executablePath);
 await rejects(f, 'EXECUTABLE_READ_FAILED');
 await writeFile(f.executablePath, 'modified probe');
 await rejects(f, 'EXECUTABLE_HASH_MISMATCH');
});

test('missing or incompatible DLL is rejected', async t => {
 const f = await fixture(t);
 await unlink(f.dllPath);
 await rejects(f, 'DLL_READ_FAILED');
 await writeFile(f.dllPath, 'different dll');
 await rejects(f, 'DLL_HASH_MISMATCH');
});

test('Ollama version and provenance must match the independent reference', async t => {
 const f = await fixture(t);
 await writeFile(f.manifestPath, JSON.stringify({...f.manifest,ollamaTag:'v0.40.26'}));
 await rejects(f, 'OLLAMA_VERSION_MISMATCH');
 await writeFile(f.manifestPath, JSON.stringify({...f.manifest,sourceSha:'b'.repeat(40)}));
 await rejects(f, 'PROVENANCE_MISMATCH');
 await writeFile(f.manifestPath, JSON.stringify({...f.manifest,runId:'51409053896'}));
 await rejects(f, 'PROVENANCE_MISMATCH');
});

test('missing, claimed or invalid qualification cannot authorize use', async t => {
 const f = await fixture(t);
 await rejects({...f,qualification:undefined,requireQualification:true}, 'QUALIFICATION_REQUIRED');
 await writeFile(f.manifestPath, JSON.stringify({...f.manifest,abiQualified:true}));
 await rejects({...f,qualification:undefined}, 'QUALIFICATION_REQUIRED');
 await rejects({...f,qualification:{...f.qualification,vocabularyOnlyQualified:false}}, 'QUALIFICATION_INVALID');
 await rejects({...f,qualification:{...f.qualification,scope:''}}, 'QUALIFICATION_INVALID');
});

test('qualification must bind executable, DLL, source, run and version', async t => {
 const f = await fixture(t);
 for (const change of [
  {sourceSha:'b'.repeat(40)}, {runId:'1'}, {ollamaTag:'v0.40.26'},
  {executableSha256:'b'.repeat(64)}, {dllSha256:'b'.repeat(64)},
 ]) await rejects({...f,qualification:{...f.qualification,...change}}, 'QUALIFICATION_IDENTITY_MISMATCH');
});

test('replacing both manifest and executable cannot replace the trust reference', async t => {
 const f = await fixture(t);
 await writeFile(f.executablePath, 'attacker');
 await writeFile(f.manifestPath, JSON.stringify({...f.manifest,executableSha256:hash('attacker')}));
 await rejects(f, 'EXECUTABLE_REFERENCE_MISMATCH');
 await rejects({...f,reference:undefined}, 'TRUST_REFERENCE_INVALID');
});
