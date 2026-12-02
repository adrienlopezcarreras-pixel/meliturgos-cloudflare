import test from 'node:test';
import assert from 'node:assert/strict';
import {generateKeyPairSync,sign,createHash,webcrypto} from 'node:crypto';
import {mkdtemp,writeFile,readFile,rm,mkdir,readdir,symlink} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {createModuleArtifactStore} from '../src/via-one/node-module-artifacts.js';
import {createUpdateVerifier,canonicalUpdateBytes} from '../src/via-one/update-verifier.js';

const time=1700000000000;
const target={edition:'founder',module_id:'workbench',channel:'stable',platform:'windows-x64',contract:'via.module.v1'};
const policy={highest_sequence:0,minimum_version:'0.0.0'};
const data=Buffer.from('VIA ONE module test payload');
const sha=createHash('sha256').update(data).digest('hex');
async function fixture(t){
 const root=await mkdtemp(join(tmpdir(),'via-artifacts-'));
 t.after(()=>rm(root,{recursive:true,force:true}));
 const {publicKey,privateKey}=generateKeyPairSync('ed25519');
 const raw=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('hex');
 const verifier=createUpdateVerifier({trustedKeys:[{id:'release-key',channel:'stable',public_key:raw}],subtle:webcrypto.subtle,now:()=>time});
 const manifest={schema:'via.one.update.v1',product:'via-one',module_id:'workbench',channel:'stable',platform:'windows-x64',contract:'via.module.v1',version:'1.0.0',sequence:1,issued_at:time-1000,expires_at:time+1000,key_id:'release-key',artifact:{id:'workbench-package',sha256:sha,size:data.length,commit:'a'.repeat(40)}};
 const envelope={manifest,signature:sign(null,canonicalUpdateBytes(manifest),privateKey).toString('hex')};
 const source=join(root,'input');await writeFile(source,data);
 let allowed=true;
 const store=await createModuleArtifactStore({root,target,verifier,admit:async()=>allowed});
 const dir=join(root,'founder','workbench','stable','windows-x64');
 return {root,store,source,dir,dest:join(dir,sha+'.artifact'),manifest,envelope,verifier,deny:()=>allowed=false};
}
test('real signed artifact is copied, atomically published, verified and reused',async t=>{
 const f=await fixture(t);
 const first=await f.store.prepare(f.envelope,policy,f.source);
 assert.equal(first.state,'artifact_stored');assert.equal(first.launchable,false);
 assert.deepEqual(await readFile(f.dest),data);
 assert.deepEqual(await f.store.inspector(f.manifest).inspect(),{size:data.length,sha256:sha});
 assert.equal((await f.store.prepare(f.envelope,policy,f.source)).state,'artifact_reused');
 assert.deepEqual(await readdir(f.dir),[sha+'.artifact']);
});
test('tampered source cannot publish and staging is removed',async t=>{
 const f=await fixture(t);await writeFile(f.source,Buffer.alloc(data.length));
 await assert.rejects(f.store.prepare(f.envelope,policy,f.source),{code:'VIA_UPDATE_ARTIFACT_MISMATCH'});
 assert.deepEqual(await readdir(f.dir),[]);
});
test('existing corrupt artifact is never overwritten',async t=>{
 const f=await fixture(t);await f.store.prepare(f.envelope,policy,f.source);
 const bad=Buffer.alloc(data.length);await writeFile(f.dest,bad);
 await assert.rejects(f.store.prepare(f.envelope,policy,f.source),{code:'VIA_ARTIFACT_LOCAL_MISMATCH'});
 assert.deepEqual(await readFile(f.dest),bad);
 assert.deepEqual(await readdir(f.dir),[sha+'.artifact']);
});
test('invalid signature and admission denial do not create storage',async t=>{
 const f=await fixture(t);
 await assert.rejects(f.store.prepare({...f.envelope,signature:'0'.repeat(128)},policy,f.source),{code:'VIA_UPDATE_SIGNATURE_INVALID'});
 f.deny();
 await assert.rejects(f.store.prepare(f.envelope,policy,f.source),{code:'VIA_ARTIFACT_ADMISSION_DENIED'});
 assert.deepEqual(await readdir(f.root),['input']);
});
test('commercial artifacts use a distinct storage tree; LAB not allowed',async t=>{
 const f=await fixture(t);
 const commercial=await createModuleArtifactStore({root:f.root,target:{...target,edition:'commercial'},verifier:f.verifier,admit:async()=>true});
 await f.store.prepare(f.envelope,policy,f.source);
 await assert.rejects(commercial.inspector(f.manifest).inspect(),{code:'ENOENT'});
 await commercial.prepare(f.envelope,policy,f.source);
 assert.deepEqual(await readFile(join(f.root,'commercial','workbench','stable','windows-x64',sha+'.artifact')),data);
 await assert.rejects(createModuleArtifactStore({root:f.root,target:{...target,edition:'commercial',channel:'lab'},verifier:f.verifier,admit:async()=>true}),{code:'VIA_RELEASE_CHANNEL_DENIED'});
});
test('directory junction or symlink cannot redirect artifact storage',async t=>{
 const f=await fixture(t);const outside=join(f.root,'other');await mkdir(outside);
 await symlink(outside,join(f.root,'founder'),'junction');
 await assert.rejects(f.store.prepare(f.envelope,policy,f.source),{code:'VIA_ARTIFACT_DIRECTORY_UNSAFE'});
 assert.deepEqual(await readdir(outside),[]);
});

test('real signature and stored artifact integrate with durable release selection',async t=>{
 const f=await fixture(t);
 const {DatabaseSync}=await import('node:sqlite');
 const {createReleaseManager}=await import('../src/via-one/release-manager.js');
 const {createSqliteReleaseStore}=await import('../src/via-one/sqlite-release-store.js');
 const db=new DatabaseSync(join(f.root,'journal.db'));
 try{
  const manager=createReleaseManager({target,store:createSqliteReleaseStore(db),verifier:f.verifier,admit:async()=>true,checkHealth:async({manifest})=>{await f.store.inspector(manifest).inspect();return true;}});
  await f.store.prepare(f.envelope,policy,f.source);
  const staged=await manager.stage(f.envelope,f.store.inspector(f.manifest));
  assert.equal(staged.active,null);assert.equal(staged.trial.sequence,1);
  const activated=await manager.resolveTrial(1);
  assert.equal(activated.active.sequence,1);assert.equal(activated.execution_authorized,false);
  await assert.rejects(manager.stage(f.envelope,f.store.inspector(f.manifest)),{code:'VIA_UPDATE_ROLLBACK_REJECTED'});
 }finally{db.close();}
});
test('separate commercial trust root rejects a founder signature',async t=>{
 const f=await fixture(t);
 const {publicKey}=generateKeyPairSync('ed25519');
 const raw=publicKey.export({format:'der',type:'spki'}).subarray(-32).toString('hex');
 const commercialVerifier=createUpdateVerifier({trustedKeys:[{id:'release-key',channel:'stable',public_key:raw}],subtle:webcrypto.subtle,now:()=>time});
 const commercial=await createModuleArtifactStore({root:f.root,target:{...target,edition:'commercial'},verifier:commercialVerifier,admit:async()=>true});
 await assert.rejects(commercial.prepare(f.envelope,policy,f.source),{code:'VIA_UPDATE_SIGNATURE_INVALID'});
 assert.deepEqual(await readdir(f.root),['input']);
});
