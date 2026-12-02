// VIA ONE — verified checkpoint transfers, isolated per tenant/workspace/owner/project.
// This module is not an HTTP route. The host supplies real authorization and quota ports.
// Développé par Adrien Lopez — attribution of original VIA ONE components.
import { normalizeProjectMutation, normalizeProjectDraft } from './project-hub.js';

export const MAX_CHECKPOINT_BYTES=8*1024*1024;
const ID=/^[A-Za-z0-9][A-Za-z0-9._-]{0,127}$/;
const HEX=/^[a-f0-9]{64}$/;
const validId=x=>typeof x==='string'&&ID.test(x)&&x!=='.'&&x!=='..';
const check=(ok,code)=>{if(!ok)throw Object.assign(new Error(code),{code});};
const scopeKey=s=>[s.tenant_id,s.workspace_id,s.owner_id].join('/');
const objectKey=(s,id,hash)=>'via-one/checkpoints/v1/'+scopeKey(s)+'/'+id+'/'+hash;
const objectId=hash=>'sha256-'+hash;
export async function sha256Bytes(bytes){
  check(globalThis.crypto?.subtle,'VIA_CRYPTO_UNAVAILABLE');
  const hash=await globalThis.crypto.subtle.digest('SHA-256',bytes);
  return Array.from(new Uint8Array(hash),n=>n.toString(16).padStart(2,'0')).join('');
}
export function createCheckpointSync({projectStore,objects,authorize,admitTransfer,now=()=>Date.now(),digest=sha256Bytes}={}){
  check(projectStore&&typeof projectStore.head==='function'&&typeof projectStore.append==='function'&&objects&&typeof objects.putIfAbsent==='function'&&typeof objects.get==='function'&&typeof authorize==='function'&&typeof admitTransfer==='function'&&typeof now==='function'&&typeof digest==='function','VIA_SYNC_CONFIG_INVALID');
  async function scope(context,action,id){
    const s=await authorize(context,{action,project_id:id});
    check(s&&validId(s.tenant_id)&&validId(s.workspace_id)&&validId(s.owner_id),'VIA_SYNC_ACCESS_DENIED');
    return {tenant_id:s.tenant_id,workspace_id:s.workspace_id,owner_id:s.owner_id};
  }
  async function recheck(context,action,id,initial){
    const s=await scope(context,action,id);
    check(scopeKey(s)===scopeKey(initial),'VIA_SYNC_SCOPE_CHANGED');
  }
  async function admit(context,s,id,direction,size){
    // Host port must enforce tenant quotas, rate limits and approved cost policy.
    check(await admitTransfer(context,{scope:{...s},project_id:id,direction,size})===true,'VIA_SYNC_QUOTA_OR_COST_DENIED');
  }
  async function checkedRead(key,expectedSize,expectedHash){
    const bytes=await objects.get(key,expectedSize);
    check(bytes instanceof Uint8Array&&bytes.byteLength===expectedSize,'VIA_SYNC_OBJECT_MISSING_OR_SIZE_MISMATCH');
    check(await digest(bytes)===expectedHash,'VIA_SYNC_INTEGRITY_FAILED');
    return bytes;
  }
  return Object.freeze({
    async saveCheckpoint(context,input,bytes,format){
      const m=normalizeProjectMutation(input);
      check(validId(m.project_id)&&m.draft.checkpoint===null&&validId(format)&&format!=='via-chunk-manifest-v1','VIA_SYNC_CHECKPOINT_INPUT_INVALID');
      check(bytes instanceof Uint8Array&&bytes.byteLength<=MAX_CHECKPOINT_BYTES,'VIA_SYNC_SIZE_INVALID');
      // Copy before asynchronous calls to avoid caller mutating the payload.
      const copy=Uint8Array.from(bytes);
      const s=await scope(context,'project.checkpoint.write',m.project_id);
      await admit(context,s,m.project_id,'upload',copy.byteLength);
      const hash=await digest(copy);
      check(typeof hash==='string'&&HEX.test(hash),'VIA_SYNC_DIGEST_INVALID');
      const key=objectKey(s,m.project_id,hash);
      await recheck(context,'project.checkpoint.write',m.project_id,s);
      await objects.putIfAbsent(key,copy,hash);
      // Verify persisted bytes even when another upload already created the key.
      await checkedRead(key,copy.byteLength,hash);
      await recheck(context,'project.checkpoint.write',m.project_id,s);
      const at=now();check(Number.isSafeInteger(at)&&at>=0,'VIA_SYNC_CLOCK_INVALID');
      const draft={...m.draft,checkpoint:{object_id:objectId(hash),sha256:hash,size:copy.byteLength,format}};
      const result=await projectStore.append(s,{...m,draft},at);
      // A revision conflict can leave an unreferenced immutable object; never
      // delete it here because another revision or retry may reference it.
      return result;
    },
    async restoreCheckpoint(context,projectId){
      check(validId(projectId),'VIA_SYNC_PROJECT_ID_INVALID');
      const s=await scope(context,'project.checkpoint.read',projectId);
      const project=await projectStore.head(s,projectId);
      check(project&&project.project_id===projectId&&Number.isSafeInteger(project.revision)&&project.revision>0,'VIA_SYNC_PROJECT_NOT_FOUND');
      const draft=normalizeProjectDraft(project.draft),c=draft.checkpoint;
      check(draft.state!=='archived'&&c&&c.format!=='via-chunk-manifest-v1'&&c.object_id===objectId(c.sha256)&&c.size<=MAX_CHECKPOINT_BYTES,'VIA_SYNC_CHECKPOINT_UNAVAILABLE');
      await admit(context,s,projectId,'download',c.size);
      await recheck(context,'project.checkpoint.read',projectId,s);
      const bytes=await checkedRead(objectKey(s,projectId,c.sha256),c.size,c.sha256);
      await recheck(context,'project.checkpoint.read',projectId,s);
      return {state:'checkpoint_verified',project_id:projectId,revision:project.revision,checkpoint:{...c},bytes,launchable:false};
    }
  });
}
