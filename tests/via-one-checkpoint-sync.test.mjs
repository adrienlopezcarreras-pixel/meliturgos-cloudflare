import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { createCheckpointSync,sha256Bytes,MAX_CHECKPOINT_BYTES } from '../src/via-one/checkpoint-sync.js';
import { createR2CheckpointStore } from '../src/via-one/r2-checkpoint-store.js';
import { createD1ProjectHubStore } from '../src/via-one/d1-project-hub-store.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';

const alice={tenant_id:'tenant-1',workspace_id:'workspace-1',owner_id:'alice'};
const bob={...alice,owner_id:'bob'};
const bytes=Uint8Array.of(1,2,3);
const mutation=(op='op-1',rev=0)=>({project_id:'project-1',operation_id:op,expected_revision:rev,draft:{title:'Example',type:'document',state:'active',module_id:'editor',capability_id:'studio.magazine.edit',checkpoint:null}});
function fixture(db){
  const files=new Map(),calls={put:0,get:0,append:0};
  const real=createD1ProjectHubStore(db);
  const projectStore={head:(...a)=>real.head(...a),append:(...a)=>{calls.append++;return real.append(...a)}};
  let allowed=true,quota=true,afterRead=null,afterPut=null;
  const objects={
    async putIfAbsent(key,value){calls.put++;if(!files.has(key))files.set(key,Uint8Array.from(value));if(afterPut)afterPut();},
    async get(key){calls.get++;const v=files.get(key);if(afterRead)afterRead();return v?Uint8Array.from(v):null;}
  };
  const sync=createCheckpointSync({projectStore,objects,authorize:async context=>allowed?context:null,admitTransfer:async()=>quota,now:()=>1000});
  return {sync,files,calls,deny:()=>{allowed=false},denyQuota:()=>{quota=false},afterRead:f=>{afterRead=f},afterPut:f=>{afterPut=f}};
}
test('real SHA-256 matches independent node crypto',async()=>{
  assert.equal(await sha256Bytes(bytes),createHash('sha256').update(bytes).digest('hex'));
});
test('checkpoint saved and restored; retries preserve project revision and same object',async()=>{
  const db=sqliteD1();try{
    const f=fixture(db),first=await f.sync.saveCheckpoint(alice,mutation(),bytes,'via-project-v1');
    assert.equal(first.state,'saved');
    assert.equal(first.project.draft.checkpoint.sha256,await sha256Bytes(bytes));
    const retry=await f.sync.saveCheckpoint(alice,mutation(),bytes,'via-project-v1');
    assert.equal(retry.state,'replayed');assert.equal(f.files.size,1);
    const restored=await f.sync.restoreCheckpoint(alice,'project-1');
    assert.deepEqual(restored.bytes,bytes);assert.equal(restored.revision,1);assert.equal(restored.launchable,false);
  }finally{db.close();}
});
test('owner isolation; same IDs do not share object keys',async()=>{
 const db=sqliteD1();try{
  const f=fixture(db);await f.sync.saveCheckpoint(alice,mutation(),bytes,'via-project-v1');
  for(const scope of [bob,{...alice,tenant_id:'tenant-2'},{...alice,workspace_id:'workspace-2'}]){
    await assert.rejects(f.sync.restoreCheckpoint(scope,'project-1'),{code:'VIA_SYNC_PROJECT_NOT_FOUND'});
    await f.sync.saveCheckpoint(scope,mutation(),bytes,'via-project-v1');
  }
  assert.equal(f.files.size,4);
 }finally{db.close();}
});
test('corrupted object cannot restore or publish a checkpoint',async()=>{
 const db=sqliteD1();try{
  const f=fixture(db);await f.sync.saveCheckpoint(alice,mutation(),bytes,'via-project-v1');
  const key=[...f.files.keys()][0];f.files.set(key,Uint8Array.of(4,5,6));
  await assert.rejects(f.sync.restoreCheckpoint(alice,'project-1'),{code:'VIA_SYNC_INTEGRITY_FAILED'});
  await assert.rejects(f.sync.saveCheckpoint(alice,mutation('op-2',1),bytes,'via-project-v1'),{code:'VIA_SYNC_INTEGRITY_FAILED'});
  assert.equal(f.calls.append,1);
 }finally{db.close();}
});
test('permissions, quota and invalid input checked before writes',async()=>{
 const db=sqliteD1();try{
  const f=fixture(db);f.denyQuota();
  await assert.rejects(f.sync.saveCheckpoint(alice,mutation(),bytes,'via-project-v1'),{code:'VIA_SYNC_QUOTA_OR_COST_DENIED'});
  f.deny();
  await assert.rejects(f.sync.saveCheckpoint(alice,mutation(),bytes,'via-project-v1'),{code:'VIA_SYNC_ACCESS_DENIED'});
  await assert.rejects(f.sync.saveCheckpoint(alice,mutation(),new Uint8Array(MAX_CHECKPOINT_BYTES+1),'via-project-v1'),{code:'VIA_SYNC_SIZE_INVALID'});
  assert.equal(f.calls.put,0);assert.equal(f.calls.append,0);
 }finally{db.close();}
});
test('revocation after upload prevents publishing, after download prevents return',async()=>{
 const db=sqliteD1();try{
  const f=fixture(db);f.afterPut(f.deny);
  await assert.rejects(f.sync.saveCheckpoint(alice,mutation(),bytes,'via-project-v1'),{code:'VIA_SYNC_ACCESS_DENIED'});
  assert.equal(f.calls.append,0);
  const f2=fixture(db);await f2.sync.saveCheckpoint(alice,mutation(),bytes,'via-project-v1');
  f2.afterRead(f2.deny);
  await assert.rejects(f2.sync.restoreCheckpoint(alice,'project-1'),{code:'VIA_SYNC_ACCESS_DENIED'});
 }finally{db.close();}
});
test('conflict does not overwrite project head',async()=>{
 const db=sqliteD1();try{
  const f=fixture(db);await f.sync.saveCheckpoint(alice,mutation(),bytes,'via-project-v1');
  const result=await f.sync.saveCheckpoint(alice,mutation('op-2',0),Uint8Array.of(4,5,6),'via-project-v1');
  assert.equal(result.state,'revision_conflict');
  assert.deepEqual((await f.sync.restoreCheckpoint(alice,'project-1')).bytes,bytes);
 }finally{db.close();}
});
test('R2 port uses conditional create and bounded reads',async()=>{
 const files=new Map();let options,reads=0;
 const store=createR2CheckpointStore({
   async put(key,value,opts){options=opts;if(files.has(key))return null;files.set(key,Uint8Array.from(value));return {};},
   async get(key){const v=files.get(key);return v?{size:v.length,arrayBuffer:async()=>{reads++;return v.slice().buffer}}:null;}
 });
 const hash=await sha256Bytes(bytes),key='via-one/checkpoints/v1/t/w/o/p/'+hash;
 assert.equal((await store.putIfAbsent(key,bytes,hash)).created,true);
 assert.equal(options.onlyIf.get('If-None-Match'),'*');assert.equal(options.sha256,hash);
 assert.equal((await store.putIfAbsent(key,bytes,hash)).created,false);
 assert.equal(await store.get(key,4),null);assert.equal(reads,0);
 assert.deepEqual(await store.get(key,3),bytes);
 await assert.rejects(store.get('../bad',3),{code:'VIA_SYNC_BUCKET_INPUT_INVALID'});
});
