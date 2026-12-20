import test from 'node:test';
import assert from 'node:assert/strict';
import {sqliteD1} from './sqlite-d1.mjs';
import {ensureCompanionSovereigntyTables} from '../../src/portability/companion-sovereignty-executor.js';
import {readMax2LocalCommandClaimFence} from '../../src/evolution/max2-local-command-fence.js';
import {expireUnclaimedMax2TeacherReceipt} from '../../src/evolution/max2-local-teacher-review.js';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';

export function registerTeacherClaimTests({fixture,sha,model,modelDigest}){
test('expired never-claimed Teacher command settles only its exact pending receipt, never replays',async()=>{
 const db=sqliteD1();
 try{
  await ensureCompanionSovereigntyTables(db);
  const created=Date.now()-115000,deadline=created+110000,now=created+115000;
  const commandId='a14b3f0e-1f24-4837-8fa9-727c10a41b11';
  const sessionId='a14b3f0e-1f24-4837-8fa9-727c10a41b12';
  const deviceId='pc-1';
  const plan={schema:'mel.sovereignty.local-command/v1',owner_authorized:true,internal_executor:true,
   steps:[{id:'sovereignty-1',action:'sovereignty.ai.invoke',payload:{
    model,model_digest:modelDigest,local_only:true,required_compute_profile:'light',
    owner_inference_deadline_ms:deadline,messages:[{role:'user',content:'synthetic only'}],max_tokens:256}}]};
  const planJson=JSON.stringify(plan);
  const record={commandId,sessionId,deadlineAt:deadline,identity:{workerSha:sha},
   planDigest:await planSha256(planJson)};
  await db.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)")
   .bind(commandId,deviceId,sessionId,planJson,'PENDING',created).run();
  const read=()=>db.prepare('SELECT * FROM computer_commands WHERE id=?').bind(commandId).first();
  assert.equal(await expireUnclaimedMax2TeacherReceipt({db,row:await read(),record,deviceId,now:deadline-1}),false);
  assert.equal((await read()).status,'PENDING');
  assert.equal(await expireUnclaimedMax2TeacherReceipt({db,row:await read(),record:{...record,sessionId:'other'},deviceId,now}),false);
  assert.equal(await expireUnclaimedMax2TeacherReceipt({db,row:await read(),record:{...record,planDigest:'e'.repeat(64)},deviceId,now}),false);
  assert.equal(await expireUnclaimedMax2TeacherReceipt({db,row:await read(),record,deviceId,now}),true);
  const row=await read();
  assert.equal(row.status,'FAILED');
  assert.equal(row.error_code,'MAX2_LOCAL_TEACHER_EXPIRED_NOT_CLAIMED');
  assert.equal(row.claimed_at,null);
  assert.equal(row.result_json,null);
  assert.equal(row.finished_at,now);
  assert.equal(await expireUnclaimedMax2TeacherReceipt({db,row,record,deviceId,now:now+1}),false);
 }finally{db.close();}
});
test('expired Teacher recovery never adjudicates running or ambiguously claimed work',async()=>{
 const db=sqliteD1();
 try{
  await ensureCompanionSovereigntyTables(db);
  const created=Date.now()-115000,deadline=created+110000,now=created+115000;
  const commandId='b14b3f0e-1f24-4837-8fa9-727c10a41b11',sessionId='b14b3f0e-1f24-4837-8fa9-727c10a41b12';
  const planJson=JSON.stringify({schema:'mel.sovereignty.local-command/v1',owner_authorized:true,internal_executor:true,
   steps:[{action:'sovereignty.ai.invoke',payload:{local_only:true,required_compute_profile:'light',owner_inference_deadline_ms:deadline}}]});
  const record={commandId,sessionId,deadlineAt:deadline,identity:{workerSha:sha},planDigest:await planSha256(planJson)};
  await db.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)")
   .bind(commandId,'pc-1',sessionId,planJson,'PENDING',created).run();
  const read=()=>db.prepare('SELECT * FROM computer_commands WHERE id=?').bind(commandId).first();
  await db.prepare("UPDATE computer_commands SET status='RUNNING',claimed_at=? WHERE id=?").bind(created+100,commandId).run();
  assert.equal(await expireUnclaimedMax2TeacherReceipt({db,row:await read(),record,deviceId:'pc-1',now}),false);
  assert.equal((await read()).status,'RUNNING');
  await db.prepare("UPDATE computer_commands SET status='PENDING' WHERE id=?").bind(commandId).run();
  assert.equal(await expireUnclaimedMax2TeacherReceipt({db,row:await read(),record,deviceId:'pc-1',now}),false);
  assert.equal((await read()).claimed_at,created+100);
 }finally{db.close();}
});
for(const ownerProfile of ['light','balanced','performance']){
 test('v3 Teacher approves once with the exact '+ownerProfile+' setting',()=>fixture(async f=>{
  assert.equal((await f.run()).kind,'LOCAL_TEACHER_REVIEW_RECORDED');
  const current=await f.canonical.get(f.job.id);
  assert.equal(current.status,'TEACHER_APPROVED');
  assert.equal(current.result_json.max2_local_teacher_receipts.length,1);
  await f.run();
  assert.equal(f.dispatches(),1);
 },{ownerProfile,claimAudit:async({plan})=>{
  assert.equal(plan.steps[0].payload.required_compute_profile,ownerProfile);
 }}));
}
test('Teacher refuses a profile switch between admission and the atomic claim',()=>fixture(async f=>{
 assert.notEqual((await f.run()).kind,'LOCAL_TEACHER_REVIEW_RECORDED');
 assert.notEqual((await f.canonical.get(f.job.id)).status,'TEACHER_APPROVED');
 assert.equal(f.dispatches(),1);
},{ownerProfile:'balanced',claimAudit:async({db,matches,plan,env,row})=>{
 await db.prepare("UPDATE computer_devices SET metadata=json_set(metadata,'$.local_compute_profile','performance') WHERE id='pc-1'").run();
 assert.equal(await matches(),null);
 const fence=await readMax2LocalCommandClaimFence({env,row,plan,now:Date.now()});
 assert.equal(fence.ok,false);
}}));
}
