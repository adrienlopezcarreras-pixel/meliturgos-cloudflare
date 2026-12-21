import test from 'node:test';
import assert from 'node:assert/strict';
import {runMax2LocalTeacherReview, isMax2TeacherPreExecutionFailure} from '../../src/evolution/max2-local-teacher-review.js';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';

async function pastTeacherExpiry(f,error){
 const job=await f.canonical.get(f.job.id);
 const old=job.result_json.max2_local_teacher_retry_archive[0].receipt;
 const sql='SELECT * FROM computer_commands WHERE id=?';
 const read=()=>f.db.prepare(sql).bind(old.commandId).first();
 const plan=JSON.parse((await read()).plan_json);
 const created=Date.now()-115000,deadlineAt=created+105000;
 plan.steps[0].payload.owner_inference_deadline_ms=deadlineAt;
 const json=JSON.stringify(plan);
 const receipt={...old,identity:{...old.identity,workerSha:'f'.repeat(40),
  ownerControlVersion:old.identity.ownerControlVersion-1},deadlineAt,planDigest:await planSha256(json)};
 await f.db.prepare("UPDATE computer_commands SET plan_json=?,created_at=?,claimed_at=NULL,finished_at=?,result_json=NULL,error_code=? WHERE id=?")
  .bind(json,created,deadlineAt,error,old.commandId).run();
 const current=await f.canonical.update(job.id,{result_json:{...job.result_json,
  max2_local_teacher_receipts:[receipt],max2_local_teacher_retry_archive:[]}},{expected:job});
 return {receipt,current,read};
}
export function registerTeacherExpiryTests({fixture,candidate}){
 for(const error of ['COMPANION_SOVEREIGNTY_TIMEOUT','COMPANION_PERIODIC_RECEIPT_EXPIRED']){
  test('rotated Teacher recognizes only the exact never-claimed terminal row from '+error,()=>fixture(async f=>{
   assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
   const {receipt,current,read}=await pastTeacherExpiry(f,error),original=await read();
   for(const delta of [
     {error_code:'COMPANION_SOVEREIGNTY_CANCELLED'},{error_code:'LOCAL_AI_OWNER_HALT'},
     {claimed_at:original.created_at},{session_id:'other'},{finished_at:receipt.deadlineAt-1},
     {finished_at:Date.now()+60000},{plan_json:original.plan_json+' '},{result_json:'null'},{status:'RUNNING'}
   ]){
    const key=Object.keys(delta)[0];
    const set=value=>f.db.prepare('UPDATE computer_commands SET '+key+'=? WHERE id=?').bind(value,receipt.commandId).run();
    await set(delta[key]);
    assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED',key);
    assert.deepEqual(await f.canonical.get(f.job.id),current);
    await set(original[key]);
   }
   const future={...receipt,identity:{...receipt.identity,ownerControlVersion:f.control.owner_control_version+1}};
   const setRecord=async record=>f.canonical.update(f.job.id,
    {result_json:{...current.result_json,max2_local_teacher_receipts:[record]}},{expected:await f.canonical.get(f.job.id)});
   await setRecord(future);
   assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RECEIPT_UNVERIFIED');
   await setRecord(receipt);
   const out=await f.run();
   assert.equal(out.kind,'LOCAL_TEACHER_RETRY_ARCHIVED',JSON.stringify(out));
   assert.equal(out.advanced,false);
   const saved=await f.canonical.get(f.job.id);
   assert.equal(saved.status,'WAITING_TEACHER');
   assert.deepEqual(saved.result_json.teacher_bridge,current.result_json.teacher_bridge);
   assert.deepEqual(saved.result_json.max2_local_teacher_receipts,[]);
   const [archived]=saved.result_json.max2_local_teacher_retry_archive;
   assert.deepEqual(archived.receipt,receipt);
   assert.equal(archived.proof.errorCode,error);
   assert.equal(isMax2TeacherPreExecutionFailure(archived.reason,archived.proof),false);
   assert.deepEqual(await read(),original);
   assert.equal(f.dispatches(),1);
  },{terminalStatus:'FAILED'}));
 }
 test('rotated Teacher rechecks the terminal row atomically on both retry and candidate drift',async()=>{
  for(const stale of [false,true])for(const field of ['claimed_at','error_code','plan_json','owner','mission']){
   await fixture(async f=>{
    assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
    const {receipt,current}=await pastTeacherExpiry(f,'COMPANION_SOVEREIGNTY_TIMEOUT');
    const old=f.db.prepare.bind(f.db);
    let raced=false;
    f.db.prepare=sql=>{
     const statement=old(sql);
     if(!/^UPDATE dev_jobs SET goal=/.test(sql))return statement;
     return {bind(...args){
      const bound=statement.bind(...args);
      return {run:async()=>{
       raced=true;
       const change=field==='claimed_at'?'created_at':field==='error_code'?"'SIGNATURE_REJECTED'":"plan_json||' '";
       if(field==='owner')await old("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.owner_stopped',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
       else if(field==='mission')await old("UPDATE dev_jobs SET goal='other goal' WHERE id=?").bind(f.job.id).run();
       else await old('UPDATE computer_commands SET '+field+'='+change+' WHERE id=?').bind(receipt.commandId).run();
       return bound.run();
      }};
     }};
    };
    const out=await runMax2LocalTeacherReview({env:f.env,job:current,repository:f.repository,runtimeLeaseOwner:f.lease,
      fetchImpl:async()=>Response.json({object:{sha:stale?'d'.repeat(40):candidate}})});
    assert.equal(raced,true,JSON.stringify(out));
    assert.equal(out.advanced,false);
    assert.equal(out.code,'MAX2_LOCAL_TEACHER_RECONCILIATION_REQUIRED');
    assert.deepEqual({...await f.canonical.get(f.job.id)},field==='mission'?{...current,goal:'other goal'}:{...current});
    assert.equal(f.dispatches(),1);
   },{terminalStatus:'FAILED'});
  }
 });

 test('rotated terminal timeout has a single winner and preserves the historical command after a HEAD change',async()=>{
  for(const stale of [false,true])await fixture(async f=>{
   assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
   const {receipt,current,read}=await pastTeacherExpiry(f,'COMPANION_PERIODIC_RECEIPT_EXPIRED');
   const original=await read();
   const results=await Promise.all(Array.from({length:12},()=>runMax2LocalTeacherReview({
    env:f.env,job:current,repository:f.repository,runtimeLeaseOwner:f.lease,
    fetchImpl:async()=>Response.json({object:{sha:stale?'d'.repeat(40):candidate}})
   })));
   const winner=stale?'LOCAL_TEACHER_STALE_ARCHIVED':'LOCAL_TEACHER_RETRY_ARCHIVED';
   assert.equal(results.filter(r=>r.kind===winner).length,1,JSON.stringify(results.map(r=>r.code)));
   const saved=await f.canonical.get(f.job.id);
   if(stale){
    assert.equal(saved.result_json.teacher_bridge,null);
    assert.deepEqual(saved.result_json.max2_local_teacher_receipts,[receipt]);
    assert.equal(saved.result_json.teacher_bridge_history.length,1);
   }else{
    assert.equal(saved.result_json.max2_local_teacher_retry_archive.length,1);
    assert.equal(saved.status,'WAITING_TEACHER');
   }
   assert.equal(f.dispatches(),1);
   assert.deepEqual(await read(),original);
  },{terminalStatus:'FAILED'});
 });
}
