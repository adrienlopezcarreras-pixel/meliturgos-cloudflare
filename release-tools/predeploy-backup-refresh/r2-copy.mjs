export const MAX_R2_SNAPSHOT_OBJECTS=10000;
export const MAX_R2_SNAPSHOT_BYTES=256*1024*1024;
export const MAX_R2_SNAPSHOT_OBJECT_BYTES=32*1024*1024;
// Explicit, backup-only profile. Ordinary release budgets stay unchanged.
export const RECOVERY_PROFILE='R2_STREAM_RECOVERY_V1';
export const RECOVERY_BYTES=5*1024**3;
export const RECOVERY_OBJECT_BYTES=64*1024**2;
// Coordinator for the existing authenticated backup sidecar. No new engine/store.
export function validateR2CopyInventory({inventory,snapshotId,recovery=false,maxBytes=recovery?RECOVERY_BYTES:MAX_R2_SNAPSHOT_BYTES}={}) {
 const objects=inventory?.objects;
 const fail=(code,diagnostic={})=>{throw Object.assign(new Error(code),{code,diagnostic:{stage:'r2-copy-preflight',...diagnostic}});};
 if(!/^system-[0-9]{17}$/.test(snapshotId||'')||!Array.isArray(objects)||inventory.objectCount!==objects.length)fail('BACKUP_R2_COPY_INVENTORY_INVALID');
 const seen=new Set();let total=0,largest=0;
 for(const [index,item] of objects.entries()){
  const reason=typeof item?.key!=='string'||!item.key?'INVALID_KEY':seen.has(item.key)?'DUPLICATE_KEY':item.key.startsWith('backups/system/')?'BACKUP_PREFIX':typeof item.etag!=='string'||!item.etag?'MISSING_ETAG':!Number.isSafeInteger(item.size)||item.size<0?'INVALID_SIZE':null;
  if(reason)fail('BACKUP_R2_COPY_INVENTORY_INVALID',{reason,object_index:index,object_count:objects.length});
  seen.add(item.key);total+=item.size;largest=Math.max(largest,item.size);
 }
 const counts={object_count:objects.length,total_bytes:total,largest_object_bytes:largest};
 if(objects.length>MAX_R2_SNAPSHOT_OBJECTS)fail('BACKUP_R2_COPY_OBJECT_COUNT_LIMIT',counts);
 const objectLimit=recovery?RECOVERY_OBJECT_BYTES:MAX_R2_SNAPSHOT_OBJECT_BYTES;
 if(largest>objectLimit)fail('BACKUP_R2_COPY_OBJECT_BYTE_LIMIT',{...counts,limit_bytes:objectLimit});
 if(!Number.isSafeInteger(maxBytes)||maxBytes<0||maxBytes>(recovery?RECOVERY_BYTES:MAX_R2_SNAPSHOT_BYTES)||total>maxBytes)fail('BACKUP_R2_COPY_BUDGET_EXCEEDED',{...counts,limit_bytes:Number.isSafeInteger(maxBytes)?maxBytes:null});
 return {objects,total,largest};
}

export async function copyR2Inventory({inventory,snapshotId,copyObject,recovery=false,maxBytes=recovery?RECOVERY_BYTES:MAX_R2_SNAPSHOT_BYTES}={}) {
 const {objects,total}=validateR2CopyInventory({inventory,snapshotId,maxBytes,recovery});
 const fail=code=>{throw Object.assign(new Error(code),{code});};
 const copied=new Array(objects.length);
 let next=0, failure;
 async function worker(){
  while(!failure && next<objects.length){
   const index=next++,item=objects[index];
   try {
    const result=await copyObject({snapshot_id:snapshotId,key:item.key,size:item.size,etag:item.etag});
    const manifest=result?.manifest,row=manifest?.objects?.[0];
    if(result?.ok!==true||manifest?.snapshot_id!==snapshotId||manifest?.objectCount!==1||manifest?.objects?.length!==1||
      row?.key!==item.key||row.size!==item.size||row.etag!==item.etag||manifest.totalBytes!==item.size||!/^[a-f0-9]{64}$/.test(row.sha256||'')||!row.backup_key?.startsWith(`backups/system/r2-bytes/${snapshotId}/`))fail('BACKUP_R2_COPY_NOT_VERIFIED');
    copied[index]=row;
   } catch(error) { failure ||= error || Error('BACKUP_R2_COPY_FAILED'); }
  }
 }
 // Drain outstanding writes before the sidecar is removed.
 await Promise.all(Array.from({length:recovery?4:1},()=>worker()));
 if(failure)throw failure;
 return {type:'MEL_R2_BYTE_BACKUP_V1',snapshot_id:snapshotId,...(recovery?{profile:RECOVERY_PROFILE}:{}),objectCount:copied.length,totalBytes:total,objects:copied};
}
