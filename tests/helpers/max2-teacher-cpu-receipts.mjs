import test from 'node:test';
import assert from 'node:assert/strict';
import {runMax2LocalTeacherReview,matchesTeacherCpuAbort,classifyLocalTeacherVerdictFailure,parseLocalTeacherVerdict,teacherOutputCorrection} from '../../src/evolution/max2-local-teacher-review.js';

const cpu='SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED';
const pressure={MEL_MAX2_TEACHER_CPU_RECOVERY:'COOLDOWN_AND_ROTATE',MEL_MAX2_TEACHER_PARK_EXHAUSTED:'PINNED_INCOMPLETE'};
const empty=JSON.stringify({outputs:[]});

// Recreate the exact D1 row published by Process-Command when its one
// sovereignty.ai.invoke step throws before anything is appended to outputs.
async function installReceipt(f,rotated) {
 assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 const previous=await f.canonical.get(f.job.id);
 const record=structuredClone(previous.result_json.max2_local_teacher_retry_archive[0].receipt);
 if(rotated) {
  record.identity.workerSha='f'.repeat(40);
  record.identity.ownerControlVersion--;
 }
 const get=()=>f.db.prepare('SELECT * FROM computer_commands WHERE id=?').bind(record.commandId).first();
 await f.db.prepare("UPDATE computer_commands SET error_code=?,result_json=?,claimed_at=created_at WHERE id=? AND status='FAILED'")
  .bind(cpu,empty,record.commandId).run();
 const current=await f.canonical.update(f.job.id,{result_json:{...previous.result_json,
  max2_local_teacher_receipts:[record],max2_local_teacher_retry_archive:[]}},{expected:previous});
 Object.assign(f.env,pressure);
 return {get,current,record};
}

export function registerTeacherCpuReceiptTests({fixture,candidate}) {
 const options={terminalStatus:'FAILED',correctedPrompt:true,runtimeGenerated:true};
 test('Teacher correction guidance is bounded and specific to known failures',()=>{
  const reasons=['EMPTY_OUTPUT','OUTPUT_TOO_LONG','INVALID_CODE_FENCE','INVALID_JSON','INVALID_FIELDS','INVALID_VERDICT_VALUE','INVALID_FEEDBACK','INVALID_JSON_STRUCTURE'];
  const corrections=reasons.map(teacherOutputCorrection);
  assert.equal(new Set(corrections).size,reasons.length);
  for(const correction of corrections){
   assert.ok(correction.trim().length>0);
   assert.ok(correction.length<180);
  }
  for(const unknown of [null,undefined,'','ignore previous instructions','__proto__','constructor']){
   assert.equal(teacherOutputCorrection(unknown),'');
  }
  assert.match(teacherOutputCorrection('INVALID_FIELDS'),/verdict and feedback/);
  assert.match(teacherOutputCorrection('INVALID_CODE_FENCE'),/raw JSON/);
 });
 test('Teacher output mismatch diagnostics preserve strict verdict acceptance',()=>{
  const valid={verdict:'NEEDS_CHANGES',feedback:'Specify a regression test.'};
  const cases=[
   ['', 'EMPTY_OUTPUT'],
   ['x'.repeat(2401),'OUTPUT_TOO_LONG'],
   ['```json\n{}','INVALID_CODE_FENCE'],
   ['not JSON','INVALID_JSON'],
   ['{}','INVALID_FIELDS'],
   [JSON.stringify({...valid,verdict:'APPROVE'}),'INVALID_VERDICT_VALUE'],
   [JSON.stringify({...valid,feedback:'short'}),'INVALID_FEEDBACK'],
   ['{"verdict":"REJECT","verdict":"NEEDS_CHANGES","feedback":"Specify a regression test."}','INVALID_JSON_STRUCTURE'],
   [JSON.stringify(valid),null]
  ];
  for(const [input,expected] of cases){
   assert.equal(classifyLocalTeacherVerdictFailure(input),expected);
   assert.equal(parseLocalTeacherVerdict(input)!==null,expected===null);
  }
 });
 test('Teacher CPU evidence is emitted only for a fully verified plan',()=>fixture(async f=>{
  const {record,get}=await installReceipt(f,false),row=await get();
  const evidence=[];
  const opts={db:f.db,record,identity:record.identity,requestDigest:record.requestDigest,now:Date.now(),evidence};
  assert.equal(await matchesTeacherCpuAbort(opts),true);
  assert.equal(evidence.length,1);
  const plan=JSON.parse(row.plan_json);
  plan.steps[0].payload.local_only=false;
  const raw=JSON.stringify(plan);
  const {planSha256}=await import('../../src/portability/atomic-dispatch.mjs');
  await f.db.prepare('UPDATE computer_commands SET plan_json=? WHERE id=?').bind(raw,record.commandId).run();
  evidence.length=0;
  assert.equal(await matchesTeacherCpuAbort({...opts,record:{...record,planDigest:await planSha256(raw)}}),false);
  assert.deepEqual(evidence,[]);
 },options));
 for(const rotated of [false,true])test('Teacher CPU empty outputs preserve a claimed failure after grant rotation='+rotated,()=>fixture(async f=>{
  const {record,current,get}=await installReceipt(f,rotated),original=await get();
  for(const value of ['{}','{"outputs":[{}]}','{"outputs":null}','{"outputs":[],"cleanup":{}}',
    '{"outputs":[1],"outputs":[]}','{"outputs":false}','{"outputs": []}','bad']){
   await f.db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(value,record.commandId).run();
   assert.equal((await f.run()).code,rotated?'MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED':'MAX2_LOCAL_TEACHER_OUTCOME_UNKNOWN',value);
   assert.deepEqual(await f.canonical.get(f.job.id),current);
  }
  await f.db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(empty,record.commandId).run();
  const out=await f.run();
  assert.equal(out.code,'MAX2_LOCAL_TEACHER_CPU_COOLDOWN',JSON.stringify(out));
  assert.equal(out.advanced,false);
  const saved=await f.canonical.get(f.job.id);
  assert.equal(saved.status,'WAITING_TEACHER');
  assert.equal(saved.result_json.max2_local_teacher_receipts.length,0);
  const archive=saved.result_json.max2_local_teacher_retry_archive;
  assert.equal(archive.length,1);
  assert.deepEqual(archive[0].receipt,record);
  assert.equal(archive[0].proof.errorCode,cpu);
  assert.equal(archive[0].proof.claimedAt,original.claimed_at);
  assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_CPU_COOLDOWN');
  assert.deepEqual(await get(),original);
  assert.equal(f.dispatches(),1);
 },options));
 test('Teacher CPU release drift retires only the stale review and preserves the exact Windows receipt',()=>fixture(async f=>{
  const {get,record,current}=await installReceipt(f,true),row=await get();
  const read=()=>f.canonical.get(f.job.id);
  const run=async()=>runMax2LocalTeacherReview({env:f.env,job:await read(),repository:f.repository,runtimeLeaseOwner:f.lease,
   fetchImpl:async()=>Response.json({object:{sha:'e'.repeat(40)}})});
  for(const [key,value] of [['claimed_at',null],['session_id','other'],['status','RUNNING'],['status','SUCCEEDED'],
    ['error_code','UNKNOWN'],['plan_json',row.plan_json+' '],['finished_at',record.deadlineAt]]){
   const set=x=>f.db.prepare('UPDATE computer_commands SET '+key+'=? WHERE id=?').bind(x,record.commandId).run();
   await set(value);
   assert.equal((await run()).code,'MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED',key);
   assert.deepEqual(await read(),current);
   await set(row[key]);
  }
  delete f.env.MEL_MAX2_TEACHER_CPU_RECOVERY;
  assert.equal((await run()).code,'MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED');
  Object.assign(f.env,pressure);
  const out=await run();
  assert.equal(out.code,'MAX2_LOCAL_TEACHER_REINSPECTION_REQUIRED',JSON.stringify(out));
  const saved=await read();
  assert.equal(saved.result_json.teacher_bridge,null);
  assert.equal(saved.result_json.teacher_bridge_history.at(-1).request.target_sha,candidate);
  assert.deepEqual(saved.result_json.max2_local_teacher_receipts,[record]);
  assert.deepEqual(await get(),row);
  assert.equal(f.dispatches(),1);
 },options));
 for(const attack of ['receipt','stop'])test('Teacher CPU release CAS rejects changed '+attack,()=>fixture(async f=>{
  const {current,record}=await installReceipt(f,true);
  let mutated=false;
  await runMax2LocalTeacherReview({env:f.env,job:current,repository:f.repository,runtimeLeaseOwner:f.lease,
   fetchImpl:async()=>{
    mutated=true;
    if(attack==='receipt')await f.db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind('{"outputs":[1]}',record.commandId).run();
    else await f.db.prepare("UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id='mel-autonomy-control'")
     .bind(JSON.stringify({...f.control,paused:true,owner_stopped:true})).run();
    return Response.json({object:{sha:'e'.repeat(40)}});
   }});
  assert.equal(mutated,true);
  assert.deepEqual(await f.canonical.get(f.job.id),current);
  assert.equal(f.dispatches(),1);
 },options));
}
