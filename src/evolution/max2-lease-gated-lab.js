// Disposable SQL lab only. Reuses the canonical heartbeat lease identity
// and database-time expiry predicate. Never acquires, renews or releases it.
import {AUTONOMY_RUNTIME_LEASE_KEY} from './autonomy-runtime-lease.js';
import {MAINTENANCE_FENCE_ID} from '../maintenance/maintenance-gate.js';
import {tickMax2OwnerGatedLab} from './max2-owner-gated-lab.js';
const wait=code=>({kind:'WAIT',code});
export async function tickMax2LeaseGatedLab(db,s,{leaseOwner,...opts}={}){
 if(!db?.prepare||typeof leaseOwner!=='string'||!/^[A-Za-z0-9_.:-]{1,180}$/.test(leaseOwner))return wait('LAB_LEASE_OWNER_INVALID');
 try{
  // Use database time rather than the synthetic quota clock. The same
  // predicates are repeated atomically on reserve/start.
  const row=await db.prepare(`SELECT last_seen FROM dev_bridge_state WHERE bridge_id=? AND status=?
    AND last_seen>(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))
    AND NOT EXISTS(SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status='PAUSED')`)
   .bind(AUTONOMY_RUNTIME_LEASE_KEY,'LEASED:'+leaseOwner,MAINTENANCE_FENCE_ID).first();
  if(!row||!Number.isSafeInteger(row.last_seen))return wait('LAB_RUNTIME_LEASE_OR_MAINTENANCE');
  return tickMax2OwnerGatedLab(db,{...s,leaseAvailable:true},{...opts,runtimeLease:{owner:leaseOwner}});
 }catch{return wait('LAB_RUNTIME_LEASE_UNAVAILABLE');}
}
