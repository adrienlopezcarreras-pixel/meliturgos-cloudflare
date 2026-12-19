import test from 'node:test';
import assert from 'node:assert/strict';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';
import {verifyParkedTeacherTerminal} from '../../src/evolution/max2-parked-teacher-terminal-proof.js';

async function fixture(){
 const request={request_id:'req-1',target_sha:'c'.repeat(40)},messages=[{role:'user',content:'Review'}],max_tokens=64;
 const identity={jobId:'job-1',requestId:'req-1',deviceId:'pc-1',workerSha:'a'.repeat(40),
 model:'local',modelDigest:'b'.repeat(64),inputDigest:await planSha256(JSON.stringify({messages,max_tokens}))};
 const plan={schema:'mel.sovereignty.local-command/v1',owner_authorized:true,internal_executor:true,
 steps:[{action:'sovereignty.ai.invoke',payload:{local_only:true,required_compute_profile:'light',
 model:identity.model,model_digest:identity.modelDigest,owner_inference_deadline_ms:2000,messages,max_tokens}}]};
 const row={status:'FAILED',session_id:'session-1',plan_json:JSON.stringify(plan),created_at:1000,claimed_at:1100,finished_at:1500};
 const receipt={schema:'mel.max2.local-teacher-receipt/v1',identity,requestId:'req-1',commandId:'cmd-1',
 sessionId:'session-1',deadlineAt:2000,requestDigest:await planSha256(JSON.stringify(request)),planDigest:await planSha256(row.plan_json)};
 const job={id:'job-1',requested_by:'mel-autonomy',status:'WAITING_DEPENDENCY',result_json:{
 dependency_wait:{reason:'MAX2_LOCAL_TEACHER_RETRY_LIMIT',previous_status:'WAITING_TEACHER',teacher_command_id:'cmd-1',teacher_request_id:'req-1'},
 teacher_bridge:{request},max2_local_teacher_receipts:[receipt]}};
 const db={prepare:()=>({bind:(id,device)=>({first:async()=>id==='cmd-1'&&device==='pc-1'?row:null})})};
 return {db,row,receipt,job,verify:()=>verifyParkedTeacherTerminal({db,job,now:3000})};
}
test('parked terminal proof accepts exact failed receipt',async()=>assert.equal(await (await fixture()).verify(),true));
test('parked terminal proof rejects active or unknown outcome',async()=>{
 for(const status of ['PENDING','RUNNING','SUCCEEDED',null]){
  const f=await fixture();f.row.status=status;assert.equal(await f.verify(),false);
 }
});
test('parked terminal proof rejects changed plan, request, session or deadline',async()=>{
 for(const mutate of [f=>{f.row.plan_json+=' ';},f=>{f.job.result_json.teacher_bridge.request.extra=true;},
 f=>{f.row.session_id='other';},f=>{f.receipt.deadlineAt=999;},f=>{f.receipt.identity.jobId='other';}]){
  const f=await fixture();mutate(f);assert.equal(await f.verify(),false);
 }
});

import {proposeParkedTeacherReinspection} from '../../src/evolution/max2-parked-teacher-reinspection-plan.js';
test('reinspection requires changed candidate and preserves parked job',async()=>{
 const f=await fixture(),before=structuredClone(f.job);
 const propose=sha=>proposeParkedTeacherReinspection({db:f.db,job:f.job,verifiedCandidateSha:sha,now:3000});
 assert.equal(await propose('c'.repeat(40)),null);
 assert.equal(await propose('invalid'),null);
 const proposal=await propose('d'.repeat(40));
 assert.equal(proposal?.requiresFreshInspection,true);
 assert.equal(proposal?.releaseAuthorized,false);
 assert.equal(proposal?.archivedBridge.request.request_id,'req-1');
 assert.deepEqual(f.job,before);
 f.row.status='RUNNING';assert.equal(await propose('d'.repeat(40)),null);
});
