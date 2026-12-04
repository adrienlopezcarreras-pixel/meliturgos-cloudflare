import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, writeFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { withAuthenticatedBackupPlaintext } from '../../release-tools/predeploy-backup-refresh/read-encrypted-envelope.mjs';
import { writeVerifiedEncryptedBackupFile } from '../../release-tools/predeploy-backup-refresh/stream-encrypted-envelope.mjs';
import { createBackupEncryptionCodec } from '../../src/backup/encrypted-backup-storage.js';
const keyBytes=new Uint8Array(32).fill(7),keyId='fixture-key';
const snapshot={id:'fixture',schema:'fixture-schema',integritySha256:'a'.repeat(64),exports:{large:'é😀'.repeat(180000)}};
async function fixture(fn){
 const dir=await mkdtemp(join(tmpdir(),'mel-envelope-test-'));const filePath=join(dir,'encrypted.json');
 try{await fn(filePath);}finally{await rm(dir,{recursive:true,force:true});}
}
async function sealed(){return createBackupEncryptionCodec({keyBytes,keyId}).seal(snapshot);}
test('independent reader authenticates both compact V1 writers and cleans plaintext',()=>fixture(async filePath=>{
 for(const writer of ['legacy','stream']){
  if(writer==='legacy')await writeFile(filePath,JSON.stringify(await sealed()));
  else{await rm(filePath);await writeVerifiedEncryptedBackupFile({snapshot,keyBytes,keyId,filePath});}
  let path;
  const result=await withAuthenticatedBackupPlaintext({filePath,keyBytes,keyId,async consume(proof){
   path=proof.filePath;assert.equal(proof.authenticated,true);assert.equal(proof.aad.snapshot_id,snapshot.id);
   const data=await readFile(path);assert.equal(proof.bytes,data.length);assert.deepEqual(JSON.parse(data),snapshot);
   assert.equal(proof.plaintext_sha256,createHash('sha256').update(data).digest('hex'));
   if(process.platform!=='win32')assert.equal((await stat(path)).mode&0o777,0o600);
   return 'ok';
  }});
  assert.equal(result,'ok');await assert.rejects(stat(path),{code:'ENOENT'});
 }
}));
test('cipher tamper and recomputed untrusted hash cannot bypass GCM',()=>fixture(async filePath=>{
 const env=await sealed(),raw=Buffer.from(env.ciphertext_b64,'base64');raw[1]^=1;env.ciphertext_b64=raw.toString('base64');
 for(const recompute of [false,true]){
  if(recompute)env.ciphertext_sha256=createHash('sha256').update(raw).digest('hex');
  await writeFile(filePath,JSON.stringify(env));
  await assert.rejects(withAuthenticatedBackupPlaintext({filePath,keyBytes,keyId,consume(){assert.fail('unauthenticated consumer');}}),recompute?/GCM_AUTHENTICATION_FAILED/:/CIPHERTEXT_HASH_MISMATCH/);
 }
}));
test('wrong key, altered AAD and wrong plaintext hash never expose data',()=>fixture(async filePath=>{
 for(const kind of ['key','aad','plain']){
  const env=await sealed();if(kind==='aad')env.aad.snapshot_id='wrong';if(kind==='plain')env.plaintext_sha256='0'.repeat(64);
  await writeFile(filePath,JSON.stringify(env));
  await assert.rejects(withAuthenticatedBackupPlaintext({filePath,keyBytes:kind==='key'?new Uint8Array(32):keyBytes,keyId,consume(){assert.fail('unauthenticated consumer');}}),kind==='plain'?/PLAINTEXT_HASH_MISMATCH/:/GCM_AUTHENTICATION_FAILED/);
 }
}));
test('truncation, duplicate metadata, invalid base64 and explicit bound fail closed',()=>fixture(async filePath=>{
 const env=await sealed(),valid=JSON.stringify(env);
 for(const [text,pattern] of [[valid.slice(0,-10),/ENVELOPE_INVALID|TRUNCATED/],[valid.replace(',"algorithm"',',"schema":"duplicate","algorithm"'),/ENVELOPE_INVALID/],[valid.replace(/("ciphertext_b64":")./,'$1!'),/BASE64_INVALID/]]){
  await writeFile(filePath,text);await assert.rejects(withAuthenticatedBackupPlaintext({filePath,keyBytes,keyId,consume(){assert.fail('invalid consumer');}}),pattern);
 }
 await writeFile(filePath,valid);await assert.rejects(withAuthenticatedBackupPlaintext({filePath,keyBytes,keyId,maxBytes:100,consume(){assert.fail('oversized consumer');}}),/SIZE_LIMIT/);
}));
test('consumer failure removes private plaintext',()=>fixture(async filePath=>{
 await writeFile(filePath,JSON.stringify(await sealed()));let path;
 await assert.rejects(withAuthenticatedBackupPlaintext({filePath,keyBytes,keyId,consume(proof){path=proof.filePath;throw Error('consumer fixture');}}),/consumer fixture/);
 await assert.rejects(stat(path),{code:'ENOENT'});
}));
