import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createChunkedCheckpointSync,normalizeChunkManifest,CHUNK_BYTES,CHUNK_FORMAT} from '../src/via-one/chunked-checkpoint-sync.js';
import {createD1ChunkReceipts} from '../src/via-one/d1-chunk-receipts.js';
import {createD1ProjectHubStore} from '../src/via-one/d1-project-hub-store.js';
import {createCheckpointSync} from '../src/via-one/checkpoint-sync.js';
import {sqliteD1} from './helpers/sqlite-d1.mjs';
const a={tenant_id:'t',workspace_id:'w',owner_id:'alice'},b={...a,owner_id:'bob'};
const hash=bytes=>createHash('sha256').update(bytes).digest('hex');
const blocks=[new Uint8Array(CHUNK_BYTES).fill(7),Uint8Array.of(1,2,3)];
const manifest={schema:CHUNK_FORMAT,format:'video-v1',size:CHUNK_BYTES+3,chunks:blocks.map(x=>({size:x.length,sha256:hash(x)}))};
const mutation=(op='op1',revision=0)=>({project_id:'p',operation_id:op,expected_revision:revision,draft:{title:'Project',type:'media',state:'active',module_id:'media',capability_id:'video.scene.edit',checkpoint:null}});
function fixture(db){
 const files=new Map();let allowed=true,quota=true,afterRead=null,afterWrite=null;
 const objects={async putIfAbsent(k,v){if(!files.has(k))files.set(k,v.slice());afterWrite?.()},async get(k){const v=files.get(k);afterRead?.();return v?.slice()||null}};
 const ports={projectStore:createD1ProjectHubStore(db),objects,receipts:createD1ChunkReceipts(db),authorize:async c=>allowed?c:null,admitTransfer:async()=>quota,now:()=>1};
 return {ports,files,service:createChunkedCheckpointSync(ports),deny:()=>allowed=false,denyQuota:()=>quota=false,afterRead:f=>afterRead=f,afterWrite:f=>afterWrite=f};
}
test('strict manifest validation and fixed chunk boundaries',()=>{
 assert.deepEqual(normalizeChunkManifest(manifest),manifest);
 for(const m of [{...manifest,size:0},{...manifest,chunks:[manifest.chunks[0]]},{...manifest,chunks:[...manifest.chunks,{size:1,sha256:'a'.repeat(64)}]},{...manifest,format:'../bad'},{...manifest,extra:true},{...manifest,chunks:new Array(2)}])assert.throws(()=>normalizeChunkManifest(m));
});
test('resume after service recreation; incomplete publication denied',async()=>{
 const db=sqliteD1();try{
  const f=fixture(db),s=f.service;
  await s.uploadBlock(a,'p',manifest,0,blocks[0]);
  const resumed=createChunkedCheckpointSync({...f.ports,receipts:createD1ChunkReceipts(db)});
  assert.deepEqual((await resumed.status(a,'p',manifest)).missing,[1]);
  await assert.rejects(resumed.publish(a,mutation(),manifest),{code:'VIA_CHUNK_INCOMPLETE'});
  await resumed.uploadBlock(a,'p',manifest,1,blocks[1]);
  await resumed.uploadBlock(a,'p',manifest,1,blocks[1]);
  assert.equal((await resumed.publish(a,mutation(),manifest)).state,'saved');
  assert.equal((await resumed.publish(a,mutation(),manifest)).state,'replayed');
  const h=await resumed.restoreManifest(a,'p');
  assert.deepEqual(h.manifest,manifest);
  for(let i=0;i<blocks.length;i++)assert.deepEqual((await resumed.restoreBlock(a,'p',h,i)).bytes,blocks[i]);
  assert.equal(f.files.size,3);
  assert.equal(h.launchable,false);
 }finally{db.close();}
});
test('receipt isolation and manifest identity prevent cross-account or cross-manifest reuse',async()=>{
 const db=sqliteD1();try{
  const f=fixture(db),s=f.service;
  await s.uploadBlock(a,'p',manifest,0,blocks[0]);
  for(const scope of [b,{...a,tenant_id:'t2'},{...a,workspace_id:'w2'}])assert.deepEqual((await s.status(scope,'p',manifest)).received,[]);
  assert.deepEqual((await s.status(a,'p',{...manifest,format:'other'})).received,[]);
  await assert.rejects(s.publish(b,mutation(),manifest),{code:'VIA_CHUNK_INCOMPLETE'});
 }finally{db.close();}
});
test('corrupt data, denied quota and revocation cannot issue receipts',async()=>{
 const db=sqliteD1();try{
  const f=fixture(db),s=f.service;
  await assert.rejects(s.uploadBlock(a,'p',manifest,1,Uint8Array.of(4,5,6)),{code:'VIA_CHUNK_INTEGRITY_FAILED'});
  assert.deepEqual((await s.status(a,'p',manifest)).received,[]);
  f.afterWrite(f.deny);
  await assert.rejects(s.uploadBlock(a,'p',manifest,1,blocks[1]),{code:'VIA_CHUNK_ACCESS_DENIED'});
  const resumed=createChunkedCheckpointSync({...f.ports,authorize:async c=>c});
  assert.deepEqual((await resumed.status(a,'p',manifest)).received,[]);
  const f2=fixture(db);f2.denyQuota();
  await assert.rejects(f2.service.uploadBlock(a,'p',manifest,1,blocks[1]),{code:'VIA_CHUNK_QUOTA_OR_COST_DENIED'});
  assert.equal(f2.files.size,0);
 }finally{db.close();}
});
test('revision pin, conflict and corrupted download fail safely',async()=>{
 const db=sqliteD1();try{
  const f=fixture(db),s=f.service;
  for(let i=0;i<blocks.length;i++)await s.uploadBlock(a,'p',manifest,i,blocks[i]);
  await s.publish(a,mutation(),manifest);
  const old=await s.restoreManifest(a,'p');
  assert.equal((await s.publish(a,mutation('op2',0),manifest)).state,'revision_conflict');
  await s.publish(a,mutation('op3',1),manifest);
  await assert.rejects(s.restoreBlock(a,'p',old,0),{code:'VIA_CHUNK_REVISION_CHANGED'});
  const head=await s.restoreManifest(a,'p');
  const key=[...f.files.keys()].find(k=>k.endsWith(manifest.chunks[1].sha256));
  f.files.set(key,Uint8Array.of(9,9,9));
  await assert.rejects(s.restoreBlock(a,'p',head,1),{code:'VIA_CHUNK_INTEGRITY_FAILED'});
 }finally{db.close();}
});
test('legacy small checkpoint path cannot impersonate chunk manifest',async()=>{
 const db=sqliteD1();try{
  const f=fixture(db),s=f.service,legacy=createCheckpointSync(f.ports);
  await assert.rejects(legacy.saveCheckpoint(a,mutation(),blocks[1],CHUNK_FORMAT),{code:'VIA_SYNC_CHECKPOINT_INPUT_INVALID'});
  for(let i=0;i<blocks.length;i++)await s.uploadBlock(a,'p',manifest,i,blocks[i]);
  await s.publish(a,mutation(),manifest);
  await assert.rejects(legacy.restoreCheckpoint(a,'p'),{code:'VIA_SYNC_CHECKPOINT_UNAVAILABLE'});
 }finally{db.close();}
});
