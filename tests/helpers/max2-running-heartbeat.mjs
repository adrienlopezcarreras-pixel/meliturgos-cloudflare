import assert from 'node:assert/strict';
import {runningCommandPermitted} from '../../src/evolution/max2-running-heartbeat.js';
import {readMax2LocalCommandClaimFence} from '../../src/evolution/max2-local-command-fence.js';

// The caller has already checked the pending claim. Only the scoped command
// can become RUNNING. All subsequent requests are pure control-state reads.
export async function assertRunningHeartbeat({env,db,row,plan,fence,expectPlan=false}){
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
 const batch=db.batch;
 let rounds=0,live;
 db.batch=async statements=>{rounds++;assert.equal(statements.length,5);return batch.call(db,statements);};
 try{live=await read();}finally{db.batch=batch;}
 assert.equal(rounds,1);
 assert.equal(live.ok,true,live.code);
 assert.equal((await permitted(live))?.id,row.id);
 const command={...row,status:'RUNNING'};
 const check=proof=>runningCommandPermitted(db,command,plan,proof);
 assert.equal(await check(live),true);
 assert.equal(await check(fence),false,'a claim cannot authorize an ongoing command');
 const job=await db.prepare(`SELECT id,result_json FROM dev_jobs WHERE json_valid(result_json)
  AND EXISTS(SELECT 1 FROM json_each(result_json,'$.max2_local_journal') WHERE json_extract(value,'$.commandId')=?)`).bind(row.id).first();
 if(expectPlan)assert.ok(job);
 if(job){
  await db.prepare("UPDATE dev_jobs SET result_json=json_set(result_json,'$.max2_owner_action_request',json('{}')) WHERE id=?").bind(job.id).run();
  assert.equal((await read()).code,'MAX2_OWNER_ACTION_REQUESTED');
  assert.equal(await check(live),false,'a previously read fence cannot override a new owner request');
  await db.prepare('UPDATE dev_jobs SET result_json=? WHERE id=?').bind(job.result_json,job.id).run();
 }
 const key='runtime-lease:autonomy-heartbeat';
 const lease=await db.prepare("SELECT * FROM dev_bridge_state WHERE bridge_id=?").bind(key).first();
 const change=(ms,status=lease.status,raw=lease.metadata_json)=>db.prepare("UPDATE dev_bridge_state SET last_seen=?,status=?,metadata_json=? WHERE bridge_id=?")
  .bind(lease.last_seen+ms,status,raw,key).run();
 await change(30000);
 assert.equal(await check(live),true,'same acquisition renewed');
 await change(-1);assert.equal(await check(live),false);
 await change(30000,'LEASED:replacement');assert.equal(await check(live),false);
 await change(30000,lease.status,'{}');assert.equal(await check(live),false);
 await change(0);
 const original=JSON.stringify(live.bindings);
 // Reproduce a heartbeat committed AFTER building the running fence. Both
 // a Teacher command and a plan command exercise this shared fixture.
 await new Promise(resolve=>setTimeout(resolve,5));
 const later=Date.now();
 await setBeat(later,{engine_direct_heartbeat_at:later,command_queue_diag:{state:'executing',received_at:later}});
 assert.equal(await permitted(live),null,'the original SQL snapshot really missed');
 assert.equal(await check(live),true,'fresh telemetry alone can be reread');
 assert.equal(JSON.stringify(live.bindings),original);
 for(const change of [{remote_access_enabled:false},{local_compute_enabled:false},
    {local_compute_profile:'off'},{local_control_grant:'withdrawn'},{unrecognized_setting:1}]){
  await setBeat(later,change);
  assert.equal(await check(live),false);
 }
 await setBeat(Date.now()+60000);
 assert.equal(await check(live),false);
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
 await new Promise(resolve=>setTimeout(resolve,5));
 await setBeat(Date.now());
 assert.equal(await check(again),false,'a newer heartbeat cannot override an owner stop');
 assert.equal((await read()).ok,false);
 assert.equal((await db.prepare('SELECT COUNT(*) AS n FROM computer_commands WHERE id=?').bind(row.id).first()).n,1);
}
