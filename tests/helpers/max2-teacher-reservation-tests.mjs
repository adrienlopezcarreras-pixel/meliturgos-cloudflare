import test from 'node:test';
import assert from 'node:assert/strict';
import {makeMax2OneClickIntent} from '../../src/evolution/max2-one-click-policy.js';
import {runMax2LocalTeacherReview} from '../../src/evolution/max2-local-teacher-review.js';

export function registerTeacherReservationTests(fixture,candidate){
// Exercise the real reservation and binding. A failed atomic batch leaves
// the command absent. Move only that fixture's deadline into the past and
// let the normal SQLite CAS produce the durable NOT_SUBMITTED proof.
async function expiredReservation(f){
 const {settleExpiredReservation}=await import('../../src/portability/atomic-dispatch.mjs');
 const db=f.db,slot='companion-ai-prevalidation:remote-receipt';
 const batch=db.batch,controller=new AbortController();
 db.batch=async()=>{controller.abort();throw Error('ATOMIC_BATCH_ABORTED');};
 try{
  await runMax2LocalTeacherReview({env:f.env,job:await f.canonical.get(f.job.id),repository:f.repository,
    runtimeLeaseOwner:f.lease,signal:controller.signal,fetchImpl:async()=>Response.json({object:{sha:candidate}})});
 }finally{db.batch=batch;}
 assert.equal(controller.signal.aborted,true);
 const read=async()=>JSON.parse((await db.prepare('SELECT state_json FROM mel_sovereignty_runtime_state WHERE id=?').bind(slot).first()).state_json);
 const write=s=>db.prepare('UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id=?').bind(JSON.stringify(s),slot).run();
 const state=await read(),job=await f.canonical.get(f.job.id);
 assert.equal(state.status,'PREPARED');
 assert.equal(state.dispatch_phase,'RESERVED');
 const record=job.result_json.max2_local_teacher_receipts[0];
 assert.equal(state.receipt.command_id,record.commandId);
 assert.equal(await db.prepare('SELECT id FROM computer_commands WHERE id=?').bind(record.commandId).first(),null);
 state.receipt.prepared_at=Date.now()-4000;
 state.receipt.deadline_at=record.deadlineAt=Date.now()-1000;
 await write(state);
 await f.canonical.update(job.id,{result_json:job.result_json},{expected:await f.canonical.get(job.id)});
 assert.equal(await settleExpiredReservation(db,{slot,raw:JSON.stringify(state)}),true);
 const saved=await read();
 assert.equal(saved.diagnosis.outcome,'NOT_SUBMITTED');
 return {record,saved,write};
}

test('Teacher reservation failures keep all real review attempts available and never resend the old command',()=>fixture(async f=>{
 const ids=new Set();
 for(let i=0;i<4;i++){
  const {record}=await expiredReservation(f);
  assert.equal(ids.has(record.commandId),false);ids.add(record.commandId);
  const a=await f.run();
  assert.equal(a.kind,'LOCAL_TEACHER_RETRY_ARCHIVED',JSON.stringify(a));
  assert.equal(f.dispatches(),0);
 }
 const history=(await f.canonical.get(f.job.id)).result_json.max2_local_teacher_retry_archive;
 assert.equal(history.length,4);
 assert.ok(history.every(a=>a.reason==='NOT_SUBMITTED'));
 assert.equal((await f.run()).kind,'LOCAL_TEACHER_REVIEW_RECORDED');
 assert.equal(f.dispatches(),1);
 const ready=await f.canonical.get(f.job.id);
 assert.equal(ready.status,'TEACHER_APPROVED');
 assert.equal(ids.has(ready.result_json.max2_local_teacher_receipts[0].commandId),false);
}));

test('Teacher reservation pre-execution budget is finite across restarts',()=>fixture(async f=>{
 for(let i=0;i<4;i++){
  await expiredReservation(f);
  assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 }
 await expiredReservation(f);
 const before=await f.canonical.get(f.job.id);
 for(let i=0;i<6;i++)assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 assert.deepEqual(await f.canonical.get(f.job.id),before);
 assert.equal(f.dispatches(),0);
}));

test('Teacher reservation cannot consume the final real attempt after two model failures',()=>fixture(async f=>{
 for(let i=0;i<2;i++)assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 await expiredReservation(f);
 assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 assert.equal(f.dispatches(),2);
 for(let i=0;i<4;i++)assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 assert.equal(f.dispatches(),3);
},{terminalStatus:'FAILED'}));

test('Teacher reservation needs a correlated terminal proof, no conflicting command and live control',()=>fixture(async f=>{
 const {saved,write,record}=await expiredReservation(f);
 const before=await f.canonical.get(f.job.id);
 for(const changed of [{dispatch_phase:'DISPATCHING'},{status:'PREPARED'},{source_sha:'f'.repeat(40)},
  {settled_at:Date.now()+60000},{settled_at:record.deadlineAt-1},{session_id:'unexpected'},
  {diagnosis:{...saved.diagnosis,status:'FAILED'}},{diagnosis:{...saved.diagnosis,replay_safe:true}},
  {receipt:{...saved.receipt,prepared_at:record.deadlineAt+1}},{acquisition:{...saved.acquisition,logical_operation_id:'bad'}}]){
   await write({...saved,...changed});
   assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_OUTCOME_UNKNOWN',JSON.stringify(changed));
   assert.deepEqual(await f.canonical.get(f.job.id),before);
 }
 await write(saved);
 await f.db.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,'other','other','{}','RUNNING',?)").bind(record.commandId,Date.now()).run();
 assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_OUTCOME_UNKNOWN');
 assert.deepEqual(await f.canonical.get(f.job.id),before);
 assert.equal(f.dispatches(),0);
}));

test('Teacher reservation settles an obsolete grant after explicit reauthorization without transferring approval',()=>fixture(async f=>{
 const {record}=await expiredReservation(f);
 const at=f.control.owner_control_version+1,head='f'.repeat(40);
 const next={...f.control,updated_at:at,owner_control_version:at,launch_approved_sha:head};
 next.max2_one_click_intent=makeMax2OneClickIntent(f.policy,next);
 await f.db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'").bind(at,JSON.stringify(next)).run();
 f.env.MEL_DEPLOYED_GIT_SHA=head;
 const repository=f.canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:at});
 const run=async()=>runMax2LocalTeacherReview({env:f.env,job:await f.canonical.get(f.job.id),repository,
  runtimeLeaseOwner:f.lease,fetchImpl:async()=>Response.json({object:{sha:head}})});
 const outcome=await run();
 assert.equal(outcome.kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 assert.equal(outcome.advanced,false,'bookkeeping is not an inference');
 assert.equal(outcome.releaseAuthorized,false);
 const {max2Decision}=await import('../../src/evolution/max2-coordination.js');
 assert.equal(max2Decision(outcome.code).replay,false);
 assert.match(max2Decision(outcome.code).message,/avant l’envoi/);
 const j=await f.canonical.get(f.job.id);
 assert.equal(j.status,'WAITING_TEACHER');
 assert.deepEqual(j.result_json.max2_local_teacher_retry_archive.at(-1).receipt,record);
 assert.equal((await run()).kind,'LOCAL_TEACHER_STALE_ARCHIVED');
 assert.equal(f.dispatches(),0);
}));

for(const fault of ['slot','command','stop','lease']){
 test('Teacher reservation CAS rejects a concurrent change to '+fault,()=>fixture(async f=>{
  const {record,saved,write}=await expiredReservation(f);
  const before=await f.canonical.get(f.job.id);
  const db=f.db,prepare=db.prepare.bind(db);
  let interrupted=false;
  db.prepare=sql=>{
   const statement=prepare(sql);
   if(!sql.includes('UPDATE dev_jobs SET result_json=?,updated_at=?')||!sql.includes('mel_sovereignty_runtime_state'))return statement;
   const run=statement.run.bind(statement);
   statement.run=async()=>{
    interrupted=true;
    if(fault==='slot')await write({...saved,settled_at:saved.settled_at+1});
    if(fault==='command')await prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,'other','other','{}','RUNNING',?)").bind(record.commandId,Date.now()).run();
    if(fault==='stop')await prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.paused',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
    if(fault==='lease')await prepare("UPDATE dev_bridge_state SET status='RELEASED' WHERE status=?").bind('LEASED:'+f.lease).run();
    return run();
   };
   return statement;
  };
  assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_ARCHIVE_UNVERIFIED');
  assert.equal(interrupted,true);
  assert.deepEqual(await f.canonical.get(f.job.id),before);
  assert.equal(f.dispatches(),0);
 }));
}

test('Teacher reservation archive cannot replenish attempts with a stale or altered proof',()=>fixture(async f=>{
 for(let i=0;i<2;i++){
  await expiredReservation(f);
  assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 }
 const prior=await f.canonical.get(f.job.id),result=structuredClone(prior.result_json);
 result.max2_local_teacher_retry_archive[0].proof.receiptDigest='7'.repeat(64);
 result.max2_local_teacher_retry_archive[1].proof.reservation.settled_at++;
 await f.canonical.update(f.job.id,{result_json:result},{expected:prior});
 assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 assert.equal(f.dispatches(),1);
},{terminalStatus:'FAILED'}));
}
