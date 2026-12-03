import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readBoundedSnapshotJson, readVerifiedBackupSnapshot } from '../../release-tools/predeploy-backup-refresh/read-snapshot-json.mjs';
import { createVerifiedBackupService } from '../../src/backup/backup-service.js';
import { backupEnvelopeAAD } from '../../src/backup/encrypted-backup-storage.js';
async function fixture(fn){const dir=await mkdtemp(join(tmpdir(),'mel-json-test-'));try{await fn(join(dir,'plain.json'));}finally{await rm(dir,{recursive:true,force:true});}}
test('incremental JSON matches native parse across UTF8 and escape boundaries',()=>fixture(async path=>{
 const value={long:'x'.repeat(262130)+'😀é\\\"'+ 'y'.repeat(300000),nested:[{},[],null,false,true,-1.23e-12],other:'\n\t'};
 await writeFile(path,JSON.stringify(value));assert.deepEqual(await readBoundedSnapshotJson(path),value);
 await writeFile(path,'{"__proto__":{"polluted":true},"constructor":7}');
 const parsed=await readBoundedSnapshotJson(path);assert.equal(Object.getPrototypeOf(parsed),Object.prototype);assert.equal(Object.hasOwn(parsed,'__proto__'),true);assert.equal({}.polluted,undefined);
}));
test('malformed, trailing and duplicate JSON is rejected rather than partially restored',()=>fixture(async path=>{
 for(const value of ['','[1,]','{"a":1,}','{"a":1,"a":2}','{"a":1,"\\u0061":2}','[01]','[true false]','{"a" 1}','{} {}','"unterminated','[1e999]','[1','{"a":}','[nullx]']){
  await writeFile(path,value);await assert.rejects(readBoundedSnapshotJson(path),/ISOLATED_JSON_/);
 }
 await writeFile(path,Buffer.from([34,255,34]));await assert.rejects(readBoundedSnapshotJson(path),/UTF8_INVALID/);
}));
test('size, token, node and nesting limits fail closed',()=>fixture(async path=>{
 await writeFile(path,'{"a":[["abcd"]]}');
 for(const [limits,pattern] of [[{maxBytes:2},/SIZE_LIMIT/],[{maxTokenChars:4},/TOKEN_LIMIT/],[{maxNodes:2},/NODE_LIMIT/],[{maxDepth:2},/DEPTH_LIMIT/]]){
  await assert.rejects(readBoundedSnapshotJson(path,limits),pattern);
 }
}));
test('canonical integrity and AAD binding are independently verified',()=>fixture(async path=>{
 let snapshot;
 const service=createVerifiedBackupService({sources:{database:async()=>({rows:[1,2,3],message:'é😀'})},storage:{async put(value){snapshot=value;},async get(){return null;}}});
 await service.create({id:'fixture'});
 const proof={authenticated:true,filePath:path,aad:backupEnvelopeAAD(snapshot,'fixture-key')};
 await writeFile(path,JSON.stringify(snapshot));
 assert.deepEqual((await readVerifiedBackupSnapshot(proof)).snapshot,snapshot);
 await assert.rejects(readVerifiedBackupSnapshot({...proof,authenticated:false}),/AUTHENTICATED_PLAINTEXT_REQUIRED/);
 await assert.rejects(readVerifiedBackupSnapshot({...proof,aad:{...proof.aad,snapshot_id:'other'}}),/AAD_MISMATCH/);
 snapshot.exports.database.rows[0]=99;await writeFile(path,JSON.stringify(snapshot));
 await assert.rejects(readVerifiedBackupSnapshot(proof),/INTEGRITY_FAILED/);
}));
