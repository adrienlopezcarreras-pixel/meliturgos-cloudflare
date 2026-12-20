import test from 'node:test';
import assert from 'node:assert/strict';
import {makeMax2OneClickIntent} from '../../src/evolution/max2-one-click-policy.js';
import {consumeMax2OneClickIntent as consumeLocalScope} from '../../src/evolution/max2-one-click-consumer.js';
import {retireStaleMax2LocalTeacherApproval} from '../../src/evolution/max2-local-teacher-review.js';

// Keep the live Teacher fixture inside the bounded code.read contract.
export function registerProofTransportCases({fixture,proofSetup,candidate}){
for(const when of ['before-review','before-grant','at-grant','unknown','stop'])
 test('V7 transport '+when+' preserves the intent and never reuses a verdict',()=>fixture(async f=>{
  const {env,db,control,policy}=f;
  env.MEL_DEPLOYED_GIT_SHA=candidate;
  control.launch_approved_sha=candidate;
  control.max2_one_click_intent=makeMax2OneClickIntent(policy,control);
  const write=()=>db.prepare("UPDATE dev_bridge_state SET metadata_json=? WHERE bridge_id='mel-autonomy-control'").bind(JSON.stringify(control)).run();
  const state=async()=>JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
  const read=()=>f.canonical.get(f.job.id);
  const prepare=db.prepare.bind(db);
  const change=()=>prepare("UPDATE computer_devices SET metadata=json_remove(metadata,'$.max2_structured_plan_contract') WHERE id='pc-1'").run();
  await write();
  let archived;
  if(when==='before-review'){
   await change();
   archived=await f.run();
  }else{
   assert.equal((await f.run()).kind,'LOCAL_TEACHER_REVIEW_RECORDED');
   const job=await read();
   let raced=false;
   if(when==='at-grant'){
    db.prepare=sql=>{
     const statement=prepare(sql);
     if(!sql.startsWith('UPDATE dev_bridge_state SET last_seen=?,status=?,metadata_json=?'))return statement;
     const run=statement.run.bind(statement);
     statement.run=async()=>{raced=true;await change();return run();};
     return statement;
    };
   }else if(when==='unknown'){
    await prepare("UPDATE computer_devices SET metadata=json_set(metadata,'$.max2_structured_plan_contract','future') WHERE id='pc-1'").run();
   }else await change();
   const attempt=await consumeLocalScope({env,job,runtimeLeaseOwner:f.lease});
   assert.equal(raced,when==='at-grant');
   assert.equal(attempt.code,raced?'MAX2_ONE_CLICK_FENCE_CHANGED':'MAX2_LOCAL_PLAN_TRANSPORT_UNAVAILABLE');
   db.prepare=prepare;
   assert.deepEqual(await read(),job);
   if(when==='stop'){control.paused=true;control.owner_stopped=true;await write();}
   archived=await retireStaleMax2LocalTeacherApproval({env,job,repository:f.repository,runtimeLeaseOwner:f.lease});
   if(when==='unknown'||when==='stop'){
    assert.equal(archived,null);assert.deepEqual(await read(),job);assert.equal(f.dispatches(),1);return;
   }
   assert.deepEqual((await read()).result_json.max2_local_teacher_receipts,job.result_json.max2_local_teacher_receipts);
  }
  assert.equal(archived?.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(archived));
  assert.equal((await read()).status,'PLANNING');
  assert.equal((await read()).result_json.teacher_bridge_history.at(-1).stale_reason,'TEACHER_PLAN_TRANSPORT_CHANGED');
  assert.deepEqual((await state()).max2_one_click_intent,control.max2_one_click_intent);
  assert.ok(!(await state()).max2_cutover);
  assert.equal(f.dispatches(),when==='before-review'?0:1);
 },proofSetup));
}
