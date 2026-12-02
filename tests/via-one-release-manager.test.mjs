import test from 'node:test';
import assert from 'node:assert/strict';
import {DatabaseSync} from 'node:sqlite';
import {createReleaseManager} from '../src/via-one/release-manager.js';
import {createSqliteReleaseStore} from '../src/via-one/sqlite-release-store.js';
const target={edition:'founder',module_id:'workbench',channel:'stable',platform:'windows-x64',contract:'via.module.v1'};
const manifest=(sequence,version)=>({module_id:target.module_id,channel:target.channel,platform:target.platform,contract:target.contract,sequence,version,artifact:{id:'package',sha256:'a'.repeat(64),size:3}});
function fixture(db){
 let health=true,allowed=true;
 // Deliberate doubles: cryptographic verification is covered separately.
 const verifier={
  async verifyEnvelope(m,p){if(m.sequence<=p.highest_sequence)throw Object.assign(Error('replay'),{code:'VIA_UPDATE_ROLLBACK_REJECTED'});return {manifest:m}},
  async verifyArtifact(ticket,source){return {state:source.ok?'artifact_verified':'invalid',manifest:ticket.manifest}}
 };
 const make=(t=target)=>createReleaseManager({target:t,store:createSqliteReleaseStore(db),verifier,admit:async()=>allowed,checkHealth:async()=>health});
 return {make,health:x=>health=x,allow:x=>allowed=x};
}
test('trial survives service restart; active pointer changes only on healthy resolution',async()=>{
 const db=new DatabaseSync(':memory:');try{
 const f=fixture(db),m=f.make();
 const trial=await m.stage(manifest(1,'1.0.0'),{ok:true});
 assert.equal(trial.active,null);assert.equal(trial.trial.sequence,1);assert.equal(trial.launchable,false);
 const resumed=f.make();assert.equal((await resumed.status()).trial.sequence,1);
 const result=await resumed.resolveTrial(1);assert.equal(result.active.sequence,1);assert.equal(result.execution_authorized,false);
 }finally{db.close();}
});
test('failed or interrupted trial preserves active version and monotonic replay floor',async()=>{
 const db=new DatabaseSync(':memory:');try{
 const f=fixture(db),m=f.make();
 await m.stage(manifest(1,'1.0.0'),{ok:true});await m.resolveTrial(1);
 await m.stage(manifest(2,'1.1.0'),{ok:true});f.health(false);
 assert.equal((await m.resolveTrial(2)).active.sequence,1);
 await m.stage(manifest(3,'1.2.0'),{ok:true});
 const r=await f.make().recoverInterruptedTrial(3);assert.equal(r.active.sequence,1);assert.equal(r.highest_sequence,3);
 await assert.rejects(m.stage(manifest(2,'1.1.0'),{ok:true}),{code:'VIA_UPDATE_ROLLBACK_REJECTED'});
 }finally{db.close();}
});
test('rollback preserves highest sequence and minimum version',async()=>{
 const db=new DatabaseSync(':memory:');try{
 const f=fixture(db),m=f.make();
 for(const [seq,v] of [[1,'1.0.0'],[2,'1.1.0']]){await m.stage(manifest(seq,v),{ok:true});await m.resolveTrial(seq);}
 const r=await m.rollback();assert.equal(r.active.sequence,1);assert.equal(r.highest_sequence,2);assert.equal(r.minimum_version,'1.1.0');
 await assert.rejects(m.rollback(),{code:'VIA_RELEASE_ROLLBACK_UNAVAILABLE'});
 }finally{db.close();}
});
test('edition isolation and commercial LAB denial',async()=>{
 const db=new DatabaseSync(':memory:');try{
 const f=fixture(db);await f.make().stage(manifest(1,'1.0.0'),{ok:true});
 assert.equal((await f.make({...target,edition:'commercial'}).status()).highest_sequence,0);
 assert.throws(()=>f.make({...target,edition:'commercial',channel:'lab'}),{code:'VIA_RELEASE_CHANNEL_DENIED'});
 }finally{db.close();}
});
test('competing selections cannot both win and denied or corrupt artifact does not advance state',async()=>{
 const db=new DatabaseSync(':memory:');try{
 const f=fixture(db),m=f.make();
 f.allow(false);await assert.rejects(m.stage(manifest(1,'1.0.0'),{ok:true}),{code:'VIA_RELEASE_ADMISSION_DENIED'});
 f.allow(true);await assert.rejects(m.stage(manifest(1,'1.0.0'),{ok:false}),{code:'VIA_RELEASE_ARTIFACT_UNVERIFIED'});
 assert.equal((await m.status()).highest_sequence,0);
 const results=await Promise.allSettled([m.stage(manifest(1,'1.0.0'),{ok:true}),f.make().stage(manifest(2,'1.1.0'),{ok:true})]);
 assert.equal(results.filter(x=>x.status==='fulfilled').length,1);
 assert.equal(results.find(x=>x.status==='rejected').reason.code,'VIA_RELEASE_CONFLICT');
 }finally{db.close();}
});

test('disk journal survives closing and reopening database',async()=>{
 const {mkdtemp,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const dir=await mkdtemp(join(tmpdir(),'via-release-'));
 let db;
 try{
  const path=join(dir,'journal.db');
  db=new DatabaseSync(path);
  const m=fixture(db).make();
  await m.stage(manifest(1,'1.0.0'),{ok:true});await m.resolveTrial(1);
  await m.stage(manifest(2,'1.1.0'),{ok:true});
  db.close();db=null;
  db=new DatabaseSync(path);
  const reopened=fixture(db).make();
  const r=await reopened.recoverInterruptedTrial(2);
  assert.equal(r.active.sequence,1);assert.equal(r.highest_sequence,2);
  assert.equal(r.trial,null);
 }finally{db?.close();await rm(dir,{recursive:true,force:true});}
});
test('two database connections cannot overwrite a concurrent release selection',async()=>{
 const {mkdtemp,rm}=await import('node:fs/promises');
 const {tmpdir}=await import('node:os');
 const {join}=await import('node:path');
 const dir=await mkdtemp(join(tmpdir(),'via-release-'));
 let a,b;
 try{
  const path=join(dir,'journal.db');
  a=new DatabaseSync(path);b=new DatabaseSync(path);
  const x=fixture(a).make(),y=fixture(b).make();
  const results=await Promise.allSettled([x.stage(manifest(1,'1.0.0'),{ok:true}),y.stage(manifest(2,'1.1.0'),{ok:true})]);
  assert.equal(results.filter(r=>r.status==='fulfilled').length,1);
  assert.equal(results.find(r=>r.status==='rejected').reason.code,'VIA_RELEASE_CONFLICT');
  assert.deepEqual(await x.status(),await y.status());
 }finally{a?.close();b?.close();await rm(dir,{recursive:true,force:true});}
});
