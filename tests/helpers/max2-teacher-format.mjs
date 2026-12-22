import test from 'node:test';
import assert from 'node:assert/strict';
import { buildLocalTeacherMessages, verifyMax2LocalTeacherApprovalReceipt } from '../../src/evolution/max2-local-teacher-review.js';

export function registerTeacherFormatTests({fixture,answer}){
test('verified malformed responses have a bounded retry budget and never approve',()=>fixture(async f=>{
 const messages=[];
 for(let i=0;i<2;i++){
  messages.push(buildLocalTeacherMessages(await f.canonical.get(f.job.id)));
  const out=await f.run();
  assert.equal(out.kind,'LOCAL_TEACHER_RETRY_ARCHIVED',JSON.stringify(out));
  assert.equal(out.code,'MAX2_LOCAL_TEACHER_VERDICT_FORMAT_RETRY');
 }
 messages.push(buildLocalTeacherMessages(await f.canonical.get(f.job.id)));
 assert.equal(new Set(messages.map(m=>m[0].content)).size,3);
 for(const m of messages.slice(1)){
  assert.deepEqual(m[1],messages[0][1]);
  assert.match(m[0].content,/APPROVE_PLAN.*NEEDS_CHANGES.*REJECT/);
  assert.doesNotMatch(m[0].content,/No valid verdict from the model/);
 }
 const stop=await f.run();
 assert.equal(stop.code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT',JSON.stringify(stop));
 assert.equal(f.dispatches(),3);
 assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 assert.equal(f.dispatches(),3);
 assert.equal((await f.canonical.get(f.job.id)).status,'WAITING_TEACHER');
},{runtimeGenerated:true,correctedPrompt:true,response:{verdict:'UNKNOWN',feedback:'No valid verdict from the model.'}}));

test('a format repair binds a fresh local verdict without replacing the evidence or upgrading an old receipt',async()=>{
 const response={verdict:'UNKNOWN',feedback:'Untrusted output must never reach the next review.'};
 await fixture(async f=>{
  const first=buildLocalTeacherMessages(await f.canonical.get(f.job.id));
  assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_VERDICT_FORMAT_RETRY');
  const retry=await f.canonical.get(f.job.id);
  const second=buildLocalTeacherMessages(retry);
  assert.deepEqual(first[1],second[1]);
  assert.notEqual(first[0].content,second[0].content);
  assert.doesNotMatch(JSON.stringify(second),/Untrusted output/);
  const proof=retry.result_json.max2_local_teacher_retry_archive[0].proof;
  assert.equal(proof.formatFailure,'INVALID_VERDICT_VALUE');
  assert.equal(proof.guidanceVersion,1);
  assert.match(second[0].content,/Copy one permitted verdict literally/);
  assert.match(second[0].content,/concrete next step/);
  const legacy=structuredClone(retry);
  delete legacy.result_json.max2_local_teacher_retry_archive[0].proof.guidanceVersion;
  assert.deepEqual(buildLocalTeacherMessages(legacy),second);
  const future=structuredClone(retry);
  future.result_json.max2_local_teacher_retry_archive[0].proof.guidanceVersion=999;
  assert.equal(buildLocalTeacherMessages(future),null);
  const old=structuredClone(retry);
  delete old.result_json.max2_local_teacher_retry_archive[0].formatRetry;
  assert.deepEqual(buildLocalTeacherMessages(old),first);
  const bad=structuredClone(retry);
  bad.result_json.max2_local_teacher_retry_archive[0].formatRetry='CORRUPT';
  assert.equal(buildLocalTeacherMessages(bad),null);
  Object.assign(response,answer);
  const out=await f.run();
  assert.equal(out.verdict,'APPROVE_PLAN',JSON.stringify(out));
  const j=await f.canonical.get(f.job.id);
  const verify=()=>verifyMax2LocalTeacherApprovalReceipt({env:f.env,job:j,intent:f.intent,policy:f.policy});
  assert.equal(await verify(),true);
  const [a]=j.result_json.max2_local_teacher_retry_archive;
  const [b]=j.result_json.max2_local_teacher_receipts;
  assert.notEqual(a.receipt.commandId,b.commandId);
  assert.notEqual(a.receipt.identity.inputDigest,b.identity.inputDigest);
  assert.equal(a.receipt.requestDigest,b.requestDigest);
  delete a.formatRetry;
  assert.equal(await verify(),false);
  assert.equal(f.dispatches(),2);
 },{response,runtimeGenerated:true,correctedPrompt:true});
});

test('a repaired verdict can still require changes and an unrelated review never inherits the retry',async()=>{
 const response={verdict:'UNKNOWN',feedback:'Invalid verdict must stay outside the prompt.'};
 await fixture(async f=>{
  const first=buildLocalTeacherMessages(await f.canonical.get(f.job.id));
  assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_VERDICT_FORMAT_RETRY');
  const other=await f.canonical.get(f.job.id);
  other.result_json.teacher_bridge.request.request_id='different-review';
  assert.deepEqual(buildLocalTeacherMessages(other),first);
  Object.assign(response,{verdict:'NEEDS_CHANGES',feedback:'Specify the test and its acceptance criterion.'});
  assert.equal((await f.run()).verdict,'NEEDS_CHANGES');
  const saved=await f.canonical.get(f.job.id);
  assert.notEqual(saved.status,'TEACHER_APPROVED');
  assert.equal(await verifyMax2LocalTeacherApprovalReceipt({env:f.env,job:saved,intent:f.intent,policy:f.policy}),false);
  assert.equal(f.dispatches(),2);
 },{response,runtimeGenerated:true,correctedPrompt:true});
});

}
