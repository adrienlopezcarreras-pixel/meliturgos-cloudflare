// Read-only orchestration. The ciphertext and authenticated plaintext are
// private, scoped to their callbacks and removed before any proof is returned.
import { withAuthenticatedBackupPlaintext } from './read-encrypted-envelope.mjs';
import { readVerifiedBackupSnapshot } from './read-snapshot-json.mjs';
import { requireFreshDecryptedSnapshot, ENCRYPTED_SNAPSHOT_KEY, MAX_ENCRYPTED_SNAPSHOT_BYTES } from './r2-snapshot-discovery.mjs';
import { proveSystemSnapshotRestore } from './system-restore-proof.mjs';
export async function restoreEncryptedSystemSnapshot({reader,key,keyBytes,keyId,autoSelected=false,expectedIntegritySha256=null,stage=()=>{}}={}){
 if(typeof key!=='string'||!ENCRYPTED_SNAPSHOT_KEY.test(key))throw Error('ISOLATED_SNAPSHOT_KEY_INVALID');
 stage('DOWNLOAD');
 const proof=await reader.withDownloadedFile(key,{maxBytes:MAX_ENCRYPTED_SNAPSHOT_BYTES,async consume(download){
  stage('DECRYPT');
  return withAuthenticatedBackupPlaintext({filePath:download.filePath,keyBytes,keyId,maxBytes:MAX_ENCRYPTED_SNAPSHOT_BYTES,async consume(authenticated){
   stage('PARSE');
   const {snapshot}=await readVerifiedBackupSnapshot(authenticated);
   stage('FRESHNESS');
   if(autoSelected)requireFreshDecryptedSnapshot(snapshot);
   if(expectedIntegritySha256!==null && (typeof expectedIntegritySha256!=='string'||!/^[a-f0-9]{64}$/.test(expectedIntegritySha256)||snapshot.integritySha256!==expectedIntegritySha256))throw Error('ISOLATED_REGISTERED_BACKUP_INTEGRITY_MISMATCH');
   // Exact object key is tied to the authenticated snapshot ID; no substitution.
   if(key!=='backups/system/'+snapshot.id+'.enc.json')throw Error('ISOLATED_SNAPSHOT_KEY_BINDING_MISMATCH');
   stage('RESTORE');
   const sizes=new Map((Array.isArray(snapshot.exports?.r2_objects?.objects)?snapshot.exports.r2_objects.objects:[]).map(row=>[row.backup_key,row.size]));
   return proveSystemSnapshotRestore(snapshot,{async get(key){
    const data=await reader.getBytes(key,{maxBytes:sizes.get(key)??32*1024*1024});
    return data===null?null:{arrayBuffer:async()=>data.buffer.slice(data.byteOffset,data.byteOffset+data.byteLength)};
   }});
  }});
 }});
 if(proof===null)throw Error('ISOLATED_R2_DOWNLOAD_FAILED');
 return proof;
}
