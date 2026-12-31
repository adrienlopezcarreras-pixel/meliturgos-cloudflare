import assert from 'node:assert/strict';
import {getAutonomyLaunchReadiness,evaluateFailureHygiene} from '../../src/evolution/launch-readiness.js';
import {queueErrorRepairs} from '../../src/diagnostics/error-ledger.js';

export async function verifyRejectedRepairQuarantine(f,job){
 const {db,env}=f;
 assert.equal(job.status,'FAILED');
 assert.equal(job.error,'TEACHER_REJECT');
 assert.equal(job.optional_context.roadmap_id,null);
 assert.equal(evaluateFailureHygiene([job]).code,'UNSCOPED_FAILED_WORK_REQUIRES_REVIEW');
 const read=async()=>getAutonomyLaunchReadiness(env,{repository:f.canonical});
 const retired={...env,MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MEL_MAX2_RETIRED:'true'};
 const {localTeacherEnabled}=await import('../../src/evolution/max2-local-teacher-review.js');
 assert.equal(localTeacherEnabled(retired),false);
 const readRetired=async(overrides={})=>getAutonomyLaunchReadiness({...retired,...overrides},{repository:f.canonical});
 const historical=await readRetired();
 assert.equal(historical.failure_hygiene.quarantined_repair_count,1);
 assert.equal(historical.failure_hygiene.unbounded_failed_count,0);
 assert.equal(historical.launch_ready,false);
 for(const overrides of [{MEL_MAX2_RETIRED:'false'},{MEL_MAX2_LOCAL_TEACHER_ENABLED:'false'},{MEL_AUTONOMY_ENGINE:'UNKNOWN'}]){
  assert.equal((await readRetired(overrides)).failure_hygiene.code,'UNSCOPED_FAILED_WORK_REQUIRES_REVIEW');
 }
 const view=await read();
 const hygiene=view.failure_hygiene;
 assert.equal(hygiene.ok,true,JSON.stringify(hygiene));
 assert.equal(hygiene.quarantined_repair_count,1);
 assert.ok(hygiene.historical_failed_count>=1);
 assert.equal(hygiene.unbounded_failed_count,0);
 assert.equal(view.launch_ready,false,'missing restore proof must still block launch');
 assert.equal(hygiene.quarantined_roadmap_ids.includes(job.id),false);
 assert.ok(!JSON.stringify(hygiene).includes(job.id));
 assert.deepEqual(await f.canonical.get(job.id),job);

 const rejected=async()=>{
  const invalid=await readRetired();
  assert.equal(invalid.failure_hygiene.code,'UNSCOPED_FAILED_WORK_REQUIRES_REVIEW');
  assert.equal(invalid.launch_ready,false);
  const stopped=await read();
  assert.equal(stopped.failure_hygiene.code,'UNSCOPED_FAILED_WORK_REQUIRES_REVIEW');
  assert.equal(stopped.launch_ready,false);
 };
 const command=job.result_json.teacher_bridge.review.provenance.command_id;
 const row=await db.prepare('SELECT result_json FROM computer_commands WHERE id=?').bind(command).first();
 await db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id=?").bind(command).run();
 await rejected();
 await db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(row.result_json,command).run();
 for(const [field,value] of [
  ['error','OTHER'],['goal',job.goal+' changed'],
  ['optional_context',JSON.stringify({...job.optional_context,source:'untrusted'})],
  ['result_json',JSON.stringify({...job.result_json,autonomy_blocked:false})],
  ['result_json',JSON.stringify({...job.result_json,max2_local_teacher_receipts:[]})],
 ]){
  const before=await db.prepare('SELECT '+field+' AS prev FROM dev_jobs WHERE id=?').bind(job.id).first();
  const write=v=>db.prepare('UPDATE dev_jobs SET '+field+'=? WHERE id=?').bind(v,job.id).run();
  await write(value);
  await rejected();
  await write(before.prev);
 }
 await db.prepare('UPDATE mel_error_ledger SET repairs=repairs+1 WHERE job_id=?').bind(job.id).run();
 await rejected();
 await db.prepare('UPDATE mel_error_ledger SET repairs=repairs-1 WHERE job_id=?').bind(job.id).run();
 const now=Date.now()+3*86400000;
 await db.prepare('UPDATE mel_error_ledger SET last_seen=?,count=count+1 WHERE job_id=?').bind(now,job.id).run();
 let called=0;
 const enqueue=async()=>{called++;return {job_id:'unexpected'};};
 for(let i=0;i<24;i++)await queueErrorRepairs(db,{now:now+i*3600000,enqueue,coreOnly:i%2===0});
 assert.equal(called,0);
 assert.equal(f.dispatches(),1);
 assert.equal((await read()).failure_hygiene.quarantined_repair_count,1);
 assert.deepEqual(await f.canonical.get(job.id),job);
}
