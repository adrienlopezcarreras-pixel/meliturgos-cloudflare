import { createR2BackupReader } from './r2-reader.mjs';
import { discoverAutomaticEncryptedSnapshot, discoverLatestRegisteredEncryptedSnapshot, ENCRYPTED_SNAPSHOT_KEY } from './r2-snapshot-discovery.mjs';
import { readFile, writeFile } from 'node:fs/promises';
import { decodeBackupEncryptionKey } from '../../src/backup/encrypted-backup-storage.js';
import { isolatedRestoreFailure } from './system-restore-proof.mjs';
import { restoreEncryptedSystemSnapshot } from './restore-encrypted-system.mjs';
let stage='CONFIGURATION';
try {
 const bucket='meliturgos-private-media';
 let key=process.env.MEL_RESTORE_SNAPSHOT_KEY||'';
 const autoSelected=!key;
 if(key && !ENCRYPTED_SNAPSHOT_KEY.test(key)) throw Error('ISOLATED_SNAPSHOT_KEY_INVALID');
 let selectionSource='EXPLICIT_KEY',expectedIntegritySha256=null;
 if(!key) {
  stage='DISCOVER';
  const options={accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.CLOUDFLARE_API_TOKEN,bucket};
  const selected=await discoverAutomaticEncryptedSnapshot(options,{
   async discoverRegistered(){
    // Bind fallback to the DB in the checked-out canonical Worker config.
    // No Worker deployment, D1 mutation, cleanup, or raw metadata output.
    const config=JSON.parse(await readFile(new URL('../../wrangler.jsonc',import.meta.url),'utf8'));
    const matches=config.d1_databases?.filter(row=>row.binding==='DB')||[];
    if(matches.length!==1)throw Error('ISOLATED_REGISTERED_BACKUP_CONFIG_INVALID');
    return discoverLatestRegisteredEncryptedSnapshot({...options,databaseId:matches[0].database_id});
   },
  });
  key=selected.key;selectionSource=selected.selectionSource;expectedIntegritySha256=selected.integritySha256;
 }
 if(!ENCRYPTED_SNAPSHOT_KEY.test(key)) throw Error('ISOLATED_SNAPSHOT_KEY_INVALID');
 const reader=createR2BackupReader({accountId:process.env.CLOUDFLARE_ACCOUNT_ID,apiToken:process.env.CLOUDFLARE_API_TOKEN,bucket});
 const proof=await restoreEncryptedSystemSnapshot({reader,key,autoSelected,expectedIntegritySha256,
  keyId:process.env.MEL_BACKUP_ENCRYPTION_KEY_ID,
  keyBytes:decodeBackupEncryptionKey(process.env.MEL_BACKUP_ENCRYPTION_KEY_B64),
  stage(value){stage=value;},
 });
 await writeFile('isolated-restore-proof.json',JSON.stringify({...proof,selection_source:selectionSource,complete_r2_listing_verified:selectionSource==='COMPLETE_R2_LIST',automatic_freshness_enforced:autoSelected},null,2),{mode:0o600});
 console.log('ISOLATED_RESTORE_VERIFIED; selection_source='+selectionSource+'; production_written=false; cleanup_authorized=false');
}catch(error){
 // Never print upstream bodies, object keys, decrypted data or secret material.
 const proof=isolatedRestoreFailure(error,stage);
 await writeFile('isolated-restore-proof.json',JSON.stringify(proof),{mode:0o600});
 // The failure proof is already allowlisted: only codes, stages, dates and counters.
 // Native annotations remain readable when signed artifact downloads are unavailable.
 if(process.env.GITHUB_ACTIONS==='true')console.log('::notice title=MEL isolated restore::'+JSON.stringify(proof));
 console.error(proof.code+'; stage='+proof.stage+'; kind='+proof.error_kind);process.exitCode=1;
}
