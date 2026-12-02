import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {createCheckpointClient} from '../src/via-one/checkpoint-client.js';
import {createChunkedCheckpointSync,CHUNK_BYTES} from '../src/via-one/chunked-checkpoint-sync.js';

const hash=async b=>createHash('sha256').update(b).digest('hex');
const scope={tenant_id:'tenant',workspace_id:'workspace',owner_id:'owner'};
const mutation={project_id:'project',operation_id:'op1',expected_revision:0,draft:{title:'Demo',type:'media',state:'active',module_id:'media',capability_id:'video.scene.edit',checkpoint:null}};
function fixture(){
 const data=new Uint8Array(CHUNK_BYTES+3).fill(7);data.set([1,2,3],CHUNK_BYTES);
 const files=new Map(),receipts=new Map(),rows=[];let uploadCalls=[],failIndex=null,corrupt=false,headChanged=false,deny=false,changed=false;
 const service=createChunkedCheckpointSync({
  digest:hash,authorize:async()=>deny?null:scope,admitTransfer:async()=>true,
  projectStore:{async head(){return rows.at(-1)||null},async append(s,m){const old=rows.find(p=>p.operation_id===m.operation_id);if(old)return {state:'replayed',project:old};if(rows.length!==m.expected_revision)return {state:'revision_conflict'};const p={project_id:m.project_id,operation_id:m.operation_id,revision:rows.length+1,draft:m.draft};rows.push(p);return {state:'saved',project:p}}},
  objects:{async putIfAbsent(k,v){if(!files.has(k))files.set(k,v.slice())},async get(k){return files.get(k)?.slice()||null}},
  receipts:{async mark(s,p,r,i){const set=receipts.get(r)||new Set();set.add(i);receipts.set(r,set)},async indices(s,p,r,a,b){return [...(receipts.get(r)||[])].filter(i=>i>=a&&i<b)},async count(s,p,r,n){return [...(receipts.get(r)||[])].filter(i=>i<n).length}}
 });
 const transport={
  status:(...args)=>service.status(scope,...args),
  async uploadBlock(p,m,i,b){uploadCalls.push(i);if(i===failIndex)throw Error('network');return service.uploadBlock(scope,p,m,i,b)},
  publish:(...args)=>service.publish(scope,...args),
  async restoreManifest(p){const r=await service.restoreManifest(scope,p);return headChanged?{...r,revision:r.revision+1}:r},
  async restoreBlock(...args){const r=await service.restoreBlock(scope,...args);if(corrupt)r.bytes[0]^=1;return r}
 };
 const source={size:data.length,async read(o,n){return data.slice(o,o+n)},async assertUnchanged(){if(changed)throw Error('changed')}};
 let stage=[],published=false,aborted=false;
 const sink={async begin(){stage=[]},async write(o,b){stage.push(b.slice())},async commit(){published=true},async abort(){stage=[];aborted=true}};
 return {data,transport,source,sink,client:createCheckpointClient({transport,digest:hash}),calls:()=>uploadCalls.slice(),fail:i=>failIndex=i,corrupt:()=>corrupt=true,changeHead:()=>headChanged=true,deny:()=>deny=true,changeSource:()=>changed=true,staged:()=>stage,published:()=>published,aborted:()=>aborted};
}
test('interrupted upload resumes only missing chunks and restores exact bytes',async()=>{
 const f=fixture();f.fail(1);
 await assert.rejects(f.client.upload(mutation,f.source,'video-v1'),/network/);
 f.fail(null);
 const r=await f.client.upload(mutation,f.source,'video-v1');
 assert.equal(r.state,'saved');assert.equal(r.uploadedBytes,3);assert.deepEqual(f.calls(),[0,1,1]);
 assert.equal((await f.client.upload(mutation,f.source,'video-v1')).uploadedBytes,0);
 const d=await f.client.download('project',f.sink);
 assert.equal(d.state,'restored');assert.equal(d.launchable,false);assert.equal(f.published(),true);
 assert.deepEqual(Buffer.concat(f.staged().map(b=>Buffer.from(b))),Buffer.from(f.data));
});
test('corrupted download aborts before publication',async()=>{
 const f=fixture();await f.client.upload(mutation,f.source,'video-v1');f.corrupt();
 await assert.rejects(f.client.download('project',f.sink),{code:'VIA_TRANSFER_BLOCK_INTEGRITY_FAILED'});
 assert.equal(f.published(),false);assert.equal(f.aborted(),true);
});
test('revision changed after last write aborts staged restore',async()=>{
 const f=fixture();await f.client.upload(mutation,f.source,'video-v1');
 await assert.rejects(f.client.download('project',f.sink,{onProgress:p=>{if(p.verifiedBytes===p.totalBytes)f.changeHead()}}),{code:'VIA_TRANSFER_REVISION_CHANGED'});
 assert.equal(f.published(),false);assert.equal(f.aborted(),true);
});
test('cancellation and source changes prevent publication',async()=>{
 const f=fixture(),ac=new AbortController();
 await assert.rejects(f.client.upload(mutation,f.source,'video-v1',{signal:ac.signal,onProgress:()=>ac.abort()}),{code:'VIA_TRANSFER_CANCELLED'});
 f.changeSource();await assert.rejects(f.client.upload(mutation,f.source,'video-v1'),/changed/);
});
test('malformed receipt page cannot skip a block',async()=>{
 const f=fixture(),client=createCheckpointClient({digest:hash,transport:{...f.transport,async status(...args){const s=await f.transport.status(...args);return {...s,missing:[0,0]}}}});
 await assert.rejects(client.upload(mutation,f.source,'video-v1'),{code:'VIA_TRANSFER_STATUS_INVALID'});
 assert.deepEqual(f.calls(),[]);
});
test('revocation after last block is checked before local commit',async()=>{
 const f=fixture();await f.client.upload(mutation,f.source,'video-v1');
 await assert.rejects(f.client.download('project',f.sink,{onProgress:p=>{if(p.verifiedBytes===p.totalBytes)f.deny()}}),{code:'VIA_CHUNK_ACCESS_DENIED'});
 assert.equal(f.published(),false);assert.equal(f.aborted(),true);
});
