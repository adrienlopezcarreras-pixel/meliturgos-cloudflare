import test from 'node:test';
import assert from 'node:assert/strict';

// Reuse the canonical SQLite fixture and local command simulator. Keep the
// source test inspected by the repair planner within the code reader budget.
export function registerTeacherDecisionTests(fixture,candidate){
for(const [verdict,status] of [['REJECT','FAILED'],['NEEDS_CHANGES','QUEUED'],['APPROVE_PLAN','TEACHER_APPROVED']])
 test('an observed Teacher verdict reaches the heartbeat and CORE without a fictitious active mission '+verdict,()=>fixture(async f=>{
  const {runAutonomyRuntimeTick}=await import('../../src/evolution/autonomy-runtime-core.js');
  const {coreMessages}=await import('../../src/evolution/max2-coordination.js');
  const {recordAutonomyProgressWatchdog}=await import('../../src/evolution/autonomy-progress-watchdog.js');
  const options={maxAutonomy:true,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl:async()=>Response.json({object:{sha:candidate}}),
   repository:f.repository,roadmap:[{id:f.job.optional_context.roadmap_id,title:'Review local stage',status:'TODO'}]};
  const tick=await runAutonomyRuntimeTick(f.env,options);
  const job=await f.canonical.get(f.job.id);
  assert.equal(tick.max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(tick.progress));
  assert.equal(job.status,status);
  assert.equal(tick.progress.job_status,status);
  assert.equal(tick.progress.active_jobs,status==='TEACHER_APPROVED'?1:0,JSON.stringify(tick.progress));
  assert.equal(tick.max2.releaseAuthorized,false);
  assert.equal(tick.max2.cloudFallbackAllowed,false);
  assert.equal(f.dispatches(),1);
  const now=Date.now();
  const watchdog=await recordAutonomyProgressWatchdog(f.db,tick,{maxAutonomy:true,now});
  assert.equal(watchdog.counters.jobs_completed,0);
  assert.equal(watchdog.last_delivered_at,null);
  if(verdict==='APPROVE_PLAN'){
   assert.equal(tick.advanced,true);
   assert.ok(tick.progress.events.includes('MAX2_LOCAL_TEACHER_REVIEW_RECORDED'));
   return;
  }
  const code=verdict==='REJECT'?'MAX2_LOCAL_TEACHER_REJECTED':'MAX2_LOCAL_TEACHER_REVISION_REQUIRED';
  assert.equal(tick.max2.code,code);
  assert.equal(tick.advanced,false);
  assert.equal(watchdog.last_block_reason,code);
  assert.equal(watchdog.tripped,false);
  const {getAutonomyControl}=await import('../../src/evolution/autonomy-control.js');
  const currentControl=await getAutonomyControl(f.db);
  const notice=(w=watchdog,control=currentControl,record=job)=>coreMessages({control,watchdog:w,jobs:[record],now})
    .find(m=>m.key.startsWith('teacher-decision-'));
  const current=notice();
  assert.ok(current,JSON.stringify([watchdog,job.status]));
  assert.match(current.text,verdict==='REJECT'?/refusé/:/révision/);
  assert.doesNotMatch(JSON.stringify(current),/PRIVATE|local-fixture|APPROVE_PLAN|livraison réussie/);
  assert.equal(notice({...watchdog,last_job_id:'other'}),undefined);
  assert.equal(notice({...watchdog,last_tick_at:new Date(now-900001).toISOString()}),undefined);
  assert.equal(notice(watchdog,{...currentControl,owner_stopped:true}),undefined);
  assert.equal(notice(watchdog,currentControl,{...job,result_json:{}}),undefined);
  for(const field of ['digest','target','request','owner','duplicate','command','record']){
   const other=structuredClone(job),r=other.result_json;
   const reply=verdict==='REJECT'?r.teacher_bridge.review:r.teacher_bridge_history.at(-1).review;
   const records=r.max2_local_teacher_receipts;
   if(field==='digest')reply.evidence[2]='x';
   if(field==='target')reply.target_sha='a'.repeat(39);
   if(field==='request')reply.request_id+='-different';
   if(field==='owner')records[0].identity.ownerControlVersion++;
   if(field==='duplicate')records.push(records[0]);
   if(field==='command')reply.provenance.command_id+='-other';
   if(field==='record')other.updated_at=now+1;
   assert.equal(notice(watchdog,currentControl,other),undefined,field);
  }
  const {readCoreLesson}=await import('../../src/diagnostics/core-learning.js');
  const {buildExecutionActivity}=await import('../../src/evolution/max2-activity.js');
  const {formatVerifiedAutonomyRuntimeResponse}=await import('../../src/api/response-grounding.js');
  const {explainCitedMax2Diagnostic}=await import('../../src/evolution/max2-chat-diagnostic.js');
  const activity=await buildExecutionActivity(f.env,{repository:f.canonical,now});
  const decision=activity.max2.teacher_decision;
  assert.equal(decision?.code,code,JSON.stringify([activity.jobs.map(j=>[j.status,j.queue_state]),activity.control,activity.watchdog?.last_job_status]));
  const result={control:currentControl,work:{active_jobs:[],max2:activity.max2,watchdog:activity.watchdog}};
  const reply=formatVerifiedAutonomyRuntimeResponse(result,{operation:'status'});
  assert.ok(reply.includes(current.text),reply);
  assert.ok(reply.includes(code));
  assert.doesNotMatch(reply,/PRIVATE|local-fixture|APPROVE_PLAN|livraison réussie/);
  assert.equal(explainCitedMax2Diagnostic(code,result,reply),reply);
  const old=await buildExecutionActivity(f.env,{repository:f.canonical,now:now+900001});
  assert.equal(old.max2.teacher_decision,undefined);
  assert.match((await readCoreLesson(f.db,now))?.key||'',/^learn-PLAN_REVIEW-/);
  const again=await recordAutonomyProgressWatchdog(f.db,{...tick,advanced:false},{maxAutonomy:true,now:now+1});
  assert.equal(notice({...again,last_tick_at:new Date(now).toISOString()})?.key,current.key);
  assert.equal((await f.db.prepare("SELECT count FROM mel_error_ledger WHERE source='core/lesson' AND code='PLAN_REVIEW'").first()).count,1);
  assert.equal(f.dispatches(),1);
 },{runtimeGenerated:true,correctedPrompt:true,response:{verdict,feedback:'PRIVATE Verify the regression and its acceptance criterion.'}}));

test('duplicate verdicts and feedback cannot overwrite the original Teacher decision',async()=>{
 const {parseLocalTeacherVerdict}=await import('../../src/evolution/max2-local-teacher-review.js');
 const feedback='Verify the test: expect "verdict": "REJECT" and a backslash \\ in the file.';
 const normal=JSON.stringify({feedback,verdict:'NEEDS_CHANGES'});
 assert.deepEqual(parseLocalTeacherVerdict(normal),{feedback,verdict:'NEEDS_CHANGES'});
 const key='\\u0076erdict';
 for(const duplicate of [
  '{"verdict":"REJECT","verdict":"APPROVE_PLAN","feedback":"Verify all the tests first."}',
  '{"verdict":"REJECT","'+key+'":"APPROVE_PLAN","feedback":"Verify all the tests first."}',
  '{"verdict":{"name":1},"verdict":"APPROVE_PLAN","feedback":"Verify all the tests first."}',
  '{"feedback":"Retry","feedback":"Verify all the tests first.","verdict":"APPROVE_PLAN"}',
 ]){
  assert.equal(parseLocalTeacherVerdict(duplicate),null);
  assert.equal(parseLocalTeacherVerdict('```json\n'+duplicate+'\n```'),null);
 }
});

test('ambiguous Teacher receipt uses the existing retry budget and cannot approve code',()=>fixture(async f=>{
 for(let i=0;i<2;i++)assert.equal((await f.run()).kind,'LOCAL_TEACHER_RETRY_ARCHIVED');
 for(let i=0;i<10;i++)assert.equal((await f.run()).code,'MAX2_LOCAL_TEACHER_RETRY_LIMIT');
 const saved=await f.canonical.get(f.job.id);
 assert.equal(saved.status,'WAITING_TEACHER');
 assert.equal(saved.result_json.teacher_bridge.review??null,null);
 assert.equal(f.dispatches(),3);
},{outputFields:{text:'{"verdict":"REJECT","verdict":"APPROVE_PLAN","feedback":"Verify all the tests first."}'}}));
}
