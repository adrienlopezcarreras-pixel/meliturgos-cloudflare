import assert from 'node:assert/strict';
import {readMax2LocalCommandClaimFence} from '../../src/evolution/max2-local-command-fence.js';

// The caller has already checked the pending claim. Only the scoped command
// can become RUNNING. All subsequent requests are pure control-state reads.
export async function assertRunningHeartbeat({env,db,row,plan,fence}){
 const result=await db.prepare("UPDATE computer_commands SET status='RUNNING',claimed_at=created_at WHERE id=? AND status='PENDING'"+fence.sql)
  .bind(row.id,...fence.bindings).run();
 assert.equal(result.meta.changes,1);
 const meta=JSON.parse((await db.prepare('SELECT metadata FROM computer_devices WHERE id=?').bind(row.device_id).first()).metadata);
 const setBeat=async (beat,more={})=>db.prepare('UPDATE computer_devices SET metadata=? WHERE id=?').bind(JSON.stringify({
  ...meta,local_compute_telemetry:{...meta.local_compute_telemetry,active_jobs:1},engine_heartbeat_at:beat,...more
 }),row.device_id).run();
 const now=Date.now();
 const read=()=>readMax2LocalCommandClaimFence({env,row,plan,mode:'running',now});
 const permitted=async proof=>db.prepare("SELECT id FROM computer_commands WHERE id=? AND status='RUNNING'"+proof.sql)
  .bind(row.id,...proof.bindings).first();
 // A device heartbeat can commit after the HTTP request begins and before
 // its last SELECT. Advance the database clock, not the heartbeat into the future.
 await new Promise(resolve=>setTimeout(resolve,25));
 assert.ok(Date.now()>now);
 await setBeat(Date.now());
 const live=await read();
 assert.equal(live.ok,true,live.code);
 assert.equal((await permitted(live))?.id,row.id);
 await setBeat(Date.now()+60000);
 assert.equal((await read()).ok,false);
 assert.equal(await permitted(live),null);
 await setBeat(Date.now()-35000);
 assert.equal((await read()).ok,false);
 await setBeat(Date.now(),{local_compute_enabled:false});
 assert.equal((await read()).ok,false);
 await setBeat(Date.now());
 const again=await read();
 assert.equal(again.ok,true);
 await db.prepare("UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id='mel-autonomy-control'").run();
 assert.equal(await permitted(again),null);
 assert.equal((await read()).ok,false);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands WHERE id=?').bind(row.id).first()).n,1);
}
