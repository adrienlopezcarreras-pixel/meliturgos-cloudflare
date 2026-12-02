// VIA ONE — resumable, bounded checkpoint transfers. Développé par Adrien Lopez.
// Host ports must enforce real authentication, quotas and immutable object storage.
import { sha256Bytes } from './checkpoint-sync.js';
import { normalizeProjectMutation, normalizeProjectDraft } from './project-hub.js';

export const CHUNK_BYTES=4*1024*1024;
export const MAX_CHUNKS=256;
export const CHUNK_FORMAT='via-chunk-manifest-v1';
const ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HEX=/^[a-f0-9]{64}$/;
const validId=x=>typeof x==='string'&&ID.test(x);
const hex=x=>typeof x==='string'&&HEX.test(x);
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
const exact=(x,keys)=>x&&typeof x==='object'&&!Array.isArray(x)&&Object.keys(x).length===keys.length&&keys.every(k=>Object.prototype.hasOwnProperty.call(x,k));
const scopeKey=s=>[s.tenant_id,s.workspace_id,s.owner_id].join('/');
const keyFor=(s,p,h)=>'via-one/checkpoints/v1/'+scopeKey(s)+'/'+p+'/'+h;
const encode=m=>Uint8Array.from(JSON.stringify(m),c=>c.charCodeAt(0));
export function normalizeChunkManifest(input){
  check(exact(input,['schema','format','size','chunks'])&&input.schema===CHUNK_FORMAT&&validId(input.format)&&input.format!==CHUNK_FORMAT,'VIA_CHUNK_MANIFEST_INVALID');
  check(Number.isSafeInteger(input.size)&&input.size>0&&input.size<=CHUNK_BYTES*MAX_CHUNKS&&Array.isArray(input.chunks)&&input.chunks.length===Math.ceil(input.size/CHUNK_BYTES),'VIA_CHUNK_SIZE_INVALID');
  const chunks=input.chunks.map((c,i)=>{
    const size=Math.min(CHUNK_BYTES,input.size-i*CHUNK_BYTES);
    check(exact(c,['size','sha256'])&&c.size===size&&hex(c.sha256),'VIA_CHUNK_ENTRY_INVALID');
    return {size,sha256:c.sha256};
  });
  // Reject sparse arrays from direct JS callers as well as malformed JSON.
  check(chunks.every(Boolean)&&Object.keys(chunks).length===chunks.length,'VIA_CHUNK_ENTRY_INVALID');
  return {schema:CHUNK_FORMAT,format:input.format,size:input.size,chunks};
}
export function createChunkedCheckpointSync({projectStore,objects,receipts,authorize,admitTransfer,digest=sha256Bytes,now=()=>Date.now()}={}){
  check(projectStore&&['head','append'].every(k=>typeof projectStore[k]==='function')&&objects&&['putIfAbsent','get'].every(k=>typeof objects[k]==='function')&&receipts&&['mark','indices','count'].every(k=>typeof receipts[k]==='function')&&[authorize,admitTransfer,digest,now].every(f=>typeof f==='function'),'VIA_CHUNK_CONFIG_INVALID');
  async function scope(ctx,action,project){
    check(validId(project),'VIA_CHUNK_PROJECT_INVALID');
    const s=await authorize(ctx,{action,project_id:project});
    check(s&&[s.tenant_id,s.workspace_id,s.owner_id].every(validId),'VIA_CHUNK_ACCESS_DENIED');
    return {tenant_id:s.tenant_id,workspace_id:s.workspace_id,owner_id:s.owner_id};
  }
  async function recheck(ctx,action,p,s){
    check(scopeKey(await scope(ctx,action,p))===scopeKey(s),'VIA_CHUNK_SCOPE_CHANGED');
  }
  async function admit(ctx,s,p,direction,size,operations){
    check(await admitTransfer(ctx,{scope:{...s},project_id:p,direction,size,operations})===true,'VIA_CHUNK_QUOTA_OR_COST_DENIED');
  }
  async function identify(input){
    const manifest=normalizeChunkManifest(input),bytes=encode(manifest),root=await digest(bytes);
    check(hex(root),'VIA_CHUNK_DIGEST_INVALID');
    return {manifest,bytes,root};
  }
  async function read(s,p,hash,size){
    const data=await objects.get(keyFor(s,p,hash),size);
    check(data instanceof Uint8Array&&data.length===size,'VIA_CHUNK_OBJECT_MISSING');
    check(await digest(data)===hash,'VIA_CHUNK_INTEGRITY_FAILED');
    return data;
  }
  const actionWrite='project.checkpoint.write',actionRead='project.checkpoint.read';
  function indexOf(i,m){check(Number.isInteger(i)&&i>=0&&i<m.chunks.length,'VIA_CHUNK_INDEX_INVALID');return m.chunks[i];}
  async function load(ctx,p,expected,operation){
    const s=await scope(ctx,actionRead,p);
    const head=await projectStore.head(s,p);
    check(head&&head.project_id===p&&Number.isSafeInteger(head.revision)&&head.revision>0,'VIA_CHUNK_PROJECT_NOT_FOUND');
    const d=normalizeProjectDraft(head.draft),c=d.checkpoint;
    check(d.state!=='archived'&&c&&c.format===CHUNK_FORMAT&&c.object_id==='sha256-'+c.sha256&&c.size<=65536,'VIA_CHUNK_CHECKPOINT_UNAVAILABLE');
    if(expected!==null)check(expected&&expected.revision===head.revision&&expected.root===c.sha256,'VIA_CHUNK_REVISION_CHANGED');
    await admit(ctx,s,p,operation,c.size,1);
    await recheck(ctx,actionRead,p,s);
    const bytes=await read(s,p,c.sha256,c.size);
    check(bytes.every(b=>b<128),'VIA_CHUNK_MANIFEST_INVALID');
    let parsed;try{parsed=JSON.parse(String.fromCharCode(...bytes));}catch{throw Object.assign(new Error('VIA_CHUNK_MANIFEST_INVALID'),{code:'VIA_CHUNK_MANIFEST_INVALID'});}
    const m=await identify(parsed);
    check(m.root===c.sha256,'VIA_CHUNK_MANIFEST_INVALID');
    return {s,revision:head.revision,...m};
  }
  return Object.freeze({
    async uploadBlock(ctx,p,input,i,data){
      const m=await identify(input),c=indexOf(i,m.manifest);
      check(data instanceof Uint8Array&&data.length===c.size,'VIA_CHUNK_BLOCK_SIZE_INVALID');
      const copy=Uint8Array.from(data),s=await scope(ctx,actionWrite,p);
      await admit(ctx,s,p,'upload_block',copy.length,2);
      check(await digest(copy)===c.sha256,'VIA_CHUNK_INTEGRITY_FAILED');
      await recheck(ctx,actionWrite,p,s);
      await objects.putIfAbsent(keyFor(s,p,c.sha256),copy,c.sha256);
      await read(s,p,c.sha256,c.size);
      await recheck(ctx,actionWrite,p,s);
      await receipts.mark(s,p,m.root,i);
      return {state:'block_verified',root:m.root,index:i};
    },
    async status(ctx,p,input,{offset=0,limit=32}={}){
      const m=await identify(input),s=await scope(ctx,actionWrite,p);
      check(Number.isInteger(offset)&&offset>=0&&offset<=m.manifest.chunks.length&&Number.isInteger(limit)&&limit>=1&&limit<=32,'VIA_CHUNK_PAGE_INVALID');
      await admit(ctx,s,p,'inspect_receipts',0,1);
      const end=Math.min(offset+limit,m.manifest.chunks.length);
      const present=new Set(await receipts.indices(s,p,m.root,offset,end));
      await recheck(ctx,actionWrite,p,s);
      return {root:m.root,total:m.manifest.chunks.length,received:Array.from({length:end-offset},(_,j)=>j+offset).filter(i=>present.has(i)),missing:Array.from({length:end-offset},(_,j)=>j+offset).filter(i=>!present.has(i)),next_offset:end<m.manifest.chunks.length?end:null};
    },
    async publish(ctx,mutation,input){
      const p=normalizeProjectMutation(mutation);
      check(p.draft.checkpoint===null,'VIA_CHUNK_CHECKPOINT_INPUT_INVALID');
      const m=await identify(input),s=await scope(ctx,actionWrite,p.project_id);
      await admit(ctx,s,p.project_id,'publish_manifest',m.bytes.length,3);
      // The receipt port is trusted: rows are issued only after verified immutable
      // block writes, and scoped to this exact ordered manifest digest.
      const count=await receipts.count(s,p.project_id,m.root,m.manifest.chunks.length);
      check(count===m.manifest.chunks.length,'VIA_CHUNK_INCOMPLETE');
      await recheck(ctx,actionWrite,p.project_id,s);
      await objects.putIfAbsent(keyFor(s,p.project_id,m.root),m.bytes,m.root);
      await read(s,p.project_id,m.root,m.bytes.length);
      await recheck(ctx,actionWrite,p.project_id,s);
      const at=now();check(Number.isSafeInteger(at)&&at>=0,'VIA_CHUNK_CLOCK_INVALID');
      return projectStore.append(s,{...p,draft:{...p.draft,checkpoint:{object_id:'sha256-'+m.root,sha256:m.root,size:m.bytes.length,format:CHUNK_FORMAT}}},at);
    },
    async restoreManifest(ctx,p){
      const m=await load(ctx,p,null,'download_manifest');
      await recheck(ctx,actionRead,p,m.s);
      return {revision:m.revision,root:m.root,manifest:m.manifest,launchable:false};
    },
    async restoreBlock(ctx,p,expected,i){
      check(expected&&Number.isSafeInteger(expected.revision)&&expected.revision>0&&hex(expected.root),'VIA_CHUNK_REVISION_REQUIRED');
      const m=await load(ctx,p,{revision:expected.revision,root:expected.root},'download_manifest'),c=indexOf(i,m.manifest);
      await admit(ctx,m.s,p,'download_block',c.size,1);
      await recheck(ctx,actionRead,p,m.s);
      const bytes=await read(m.s,p,c.sha256,c.size);
      await recheck(ctx,actionRead,p,m.s);
      return {revision:m.revision,root:m.root,index:i,bytes,launchable:false};
    }
  });
}
