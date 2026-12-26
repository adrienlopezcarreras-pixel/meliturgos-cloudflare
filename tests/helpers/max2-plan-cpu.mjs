import assert from 'node:assert/strict';

export async function finishPlanAttempt({env,db,row,plan,delivery,incomplete,expiry,deadline,dispatches,readMax2LocalCommandClaimFence}){
 const p=plan.steps[0].payload;
 if(expiry&&dispatches===5){
  // Simulate the executor's conditional timeout without a native claim.
  await db.prepare("UPDATE computer_commands SET status='FAILED',error_code='COMPANION_SOVEREIGNTY_TIMEOUT',finished_at=? WHERE id=? AND status='PENDING' AND claimed_at IS NULL AND result_json IS NULL")
   .bind(p.owner_inference_deadline_ms,row.id).run();
  return;
 }
 const fence=await readMax2LocalCommandClaimFence({env,row,plan,now:Date.now()});
 assert.ok(fence.ok&&fence.required);
 const claim=await db.prepare("SELECT id FROM computer_commands WHERE id=? AND device_id=? AND status='PENDING'"+fence.sql)
  .bind(row.id,row.device_id,...fence.bindings).first();
 assert.equal(claim?.id,row.id);
 assert.equal(p.local_only,true);
 if(incomplete&&dispatches===6){
  await db.prepare("UPDATE computer_commands SET status='FAILED',error_code='SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE',result_json=?,claimed_at=created_at,finished_at=? WHERE id=?")
   .bind('{"outputs":[]}',Date.now(),row.id).run();
  return;
 }
 if(!delivery||dispatches<6)assert.match(p.messages[0].content,/seven string keys/);
 if(deadline&&dispatches===5){
  await db.prepare("UPDATE computer_commands SET status='FAILED',error_code='SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED',result_json=?,claimed_at=created_at+1,finished_at=? WHERE id=?")
   .bind('{"outputs":[]}',p.owner_inference_deadline_ms+329,row.id).run();
  return;
 }
 if(!delivery&&dispatches===5){
  await db.prepare("UPDATE computer_commands SET status='FAILED',error_code='SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED',result_json=?,claimed_at=created_at,finished_at=? WHERE id=?")
   .bind('{"outputs":[]}',Date.now(),row.id).run();
  return;
 }
 const answer={decision:'IMPLEMENT',fix:'preserve panel events',reuse:'existing list',test:'reopen keeps two',
  risk:'duplicate rows',rollback:'revert diff',acceptance:'two distinct events'};
 if(delivery&&dispatches>6)assert.match(p.messages[0].content,/MAX2 local Council/);
 const text=delivery&&dispatches>6?'REGRESSION':JSON.stringify(dispatches===4?{decision:'IMPLEMENT'}:delivery&&dispatches===6?
  {find:'blocked === true',replace:'blocked === true || blocked === 1',add:"assert.equal(receipt({blocked:1}).status,'BLOCKED');"}:answer);
 const result={outputs:[{action:'sovereignty.ai.invoke',backend:'ollama-localhost',network_scope:'localhost-only',
  ollama_cloud_disabled:true,model:p.model,model_digest:p.model_digest,text}]};
 await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',result_json=?,claimed_at=created_at,finished_at=? WHERE id=?")
  .bind(JSON.stringify(result),Date.now(),row.id).run();
}

export async function checkCpuPlanRecovery({f,tick,read,stage}){
 let last;
 for(let i=0;i<5&&f.dispatches()<5;i++)last=await tick();
 const deadline=stage.startsWith('cpu-deadline'),expiry=deadline||stage.startsWith('cpu-expiry');
 const cooldown=deadline?'MAX2_LOCAL_PLAN_DEADLINE_COOLDOWN':expiry?'MAX2_LOCAL_PLAN_EXPIRED_BEFORE_CLAIM':'MAX2_LOCAL_PLAN_CPU_COOLDOWN';
 if(!expiry)assert.equal(last.max2.code,cooldown,JSON.stringify(last.max2));
 assert.equal(f.dispatches(),5);
 const before=(await read()).result_json.max2_local_journal;
 const [first,failed]=before;
 const failedRow=await f.db.prepare('SELECT finished_at FROM computer_commands WHERE id=?').bind(failed.commandId).first();
 assert.ok(Number.isSafeInteger(failedRow?.finished_at));
 const real=Date.now;
 try{
  if(expiry){
   const {tryAcquireAutonomyRuntimeLease,releaseAutonomyRuntimeLease}=await import('../../src/evolution/autonomy-runtime-lease.js');
   // A simulated future terminal receipt is not yet recovery evidence.
   const premature=await tick();
   assert.notEqual(premature.max2?.code,cooldown);
   assert.equal(f.dispatches(),5);
   assert.deepEqual((await read()).result_json.max2_local_journal,before);
   await releaseAutonomyRuntimeLease({db:f.db,owner:f.lease});
   Date.now=()=>failedRow.finished_at+1;
   f.lease='new-expiry-lease';
   assert.equal((await tryAcquireAutonomyRuntimeLease({db:f.db,owner:f.lease,now:Date.now()})).acquired,true);
  }
  const refused=await tick();
  assert.equal(refused.max2.code,cooldown,JSON.stringify(refused.max2));
  assert.equal(f.dispatches(),5);
  Date.now=()=>failedRow.finished_at+62000;
  const sample=async cpu=>{
   const m=JSON.parse((await f.db.prepare("SELECT metadata FROM computer_devices WHERE id='pc-1'").first()).metadata);
   m.engine_heartbeat_at=Date.now();
   Object.assign(m.local_compute_telemetry,{cpu_percent:cpu,observed_at:Date.now()});
   await f.db.prepare("UPDATE computer_devices SET metadata=?,last_seen_at=? WHERE id='pc-1'").bind(JSON.stringify(m),Date.now()).run();
  };
  await sample(64);
  assert.equal((await tick()).max2.code,cooldown);
  assert.equal(f.dispatches(),5);
  await sample(12);
  const {cpuPlanReady}=await import('../../src/evolution/max2-plan-cpu.js');
  const now=Date.now();
  for(const deviceId of [undefined,null,'','   ','other-device']){
   assert.equal(await cpuPlanReady(f.env,{deviceId},now-1,now),false);
  }
  if(stage.endsWith('-stop')){
   const raw=await f.db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first();
   await f.db.prepare("UPDATE dev_bridge_state SET status='PAUSED',metadata_json=? WHERE bridge_id='mel-autonomy-control'")
    .bind(JSON.stringify({...JSON.parse(raw.metadata_json),paused:true,owner_stopped:true,max_autonomy:false})).run();
  }
  if(stage.endsWith('-race')){
   const prepare=f.db.prepare.bind(f.db);
   let raced=false;
   f.db.prepare=sql=>{
    if(!raced&&sql.startsWith('UPDATE dev_jobs SET')&&sql.includes('computer_commands')){
     raced=true;
     prepare("UPDATE computer_commands SET result_json='{}' WHERE id=?").bind(failed.commandId).runSync();
    }
    // Advance only the polling deadline after a failed compare-and-swap.
    // The transport must still observe the absent, never-dispatched ID.
    if(raced&&sql.startsWith('SELECT status,result_json,error_code')&&sql.includes('computer_commands'))
      Date.now=()=>failedRow.finished_at+(expiry?400000:200000);
    return prepare(sql);
   };
   await tick();
   assert.equal(raced,true);
  }else await tick();
  const after=(await read()).result_json;
  if(stage!=='cpu-plan'&&stage!=='cpu-expiry'&&stage!=='cpu-deadline'){
   assert.deepEqual(after.max2_local_journal,before);
   assert.equal(f.dispatches(),5);
   return;
  }
  assert.equal(f.dispatches(),6);
  assert.deepEqual(after.max2_local_journal[0],first);
  assert.notEqual(after.max2_local_journal[1].commandId,failed.commandId);
  const archive=deadline?after.max2_plan_deadline_archive:expiry?after.max2_plan_expiry_archive:after.max2_plan_cpu_archive;
  assert.deepEqual(archive[0].receipt,failed);
  assert.equal(archive[0].replaySafe,false);
  if(deadline){
   assert.equal(archive[0].deadlineAfterClaim,true);
   assert.equal(archive[0].errorCode,'SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED');
   assert.ok(archive[0].claimedAt>0);
  }else if(expiry){
   assert.equal(archive[0].expiredBeforeClaim,true);
   assert.equal(archive[0].errorCode,'COMPANION_SOVEREIGNTY_TIMEOUT');
   assert.equal(archive[0].claimedAt,null);
  }
  assert.equal((await f.db.prepare("SELECT status FROM computer_commands WHERE id=?").bind(failed.commandId).first()).status,'FAILED');
  await tick();
  assert.equal(f.dispatches(),6);
  assert.equal((await read()).result_json.work_dag.status,'COMPLETED');
 }finally{Date.now=real;}
}

export async function checkTestBridge({f,tick,read,heartbeat,legacy}){
 const {verifyMax2BridgeAuthorization:check}=await import('../../src/evolution/max2-owner-cutover.js');
 const {readyJobsFromD1}=await import('../../src/evolution/cloud-bridge-dispatch.js');
 const {db,env}=f,opts={requireLocal:true,env};
 const steps=[];
 for(let i=0;i<9;i++){
  const result=await tick();
  steps.push(result.max2?.code||result.max2?.kind||result.progress?.block_reason);
  if(result.max2?.code==='MAX2_LOCAL_BRIDGE_VALIDATION_PENDING')break;
 }
 assert.equal(steps.at(-1),'MAX2_LOCAL_BRIDGE_VALIDATION_PENDING',JSON.stringify(steps));
 const job=await read();
 assert.equal(f.dispatches(),6);
 assert.equal((await check(db,job,{requireLocal:true})).allowed,false);
 assert.equal((await check(db,{...job,files_json:[]},opts)).allowed,false);
 assert.equal((await check(db,job,opts)).delivery,true);
 assert.equal((await readyJobsFromD1(db,opts))[0]?.id,job.id);
 const claimed=await f.canonical.claimPrepared(job.id,opts);
 assert.equal(claimed?.status,'CLAIMED');
 assert.equal(await f.canonical.claimPrepared(job.id,opts),null);
 assert.equal((await check(db,claimed,opts)).delivery,true);
 const {deliveryResult}=await import('../../src/evolution/max2-delivery.js');
 const bridge={status:'REPAIR_REQUIRED',mode:'GITHUB_CLOUD_BRIDGE',github_run_id:27,needs_repair:true,applied_files:[],
  candidate_branch:'candidate/mel-clean-autonomy',candidate_sha:env.MEL_DEPLOYED_GIT_SHA,tests:[{executed:true,passed:false,exit_code:1,command:'test'}]};
 const identity={sha:bridge.candidate_sha,run_id:27,ref:'refs/heads/main'};
 const green={...bridge,needs_repair:false,candidate_sha:'8'.repeat(40),applied_files:claimed.files_json.map(f=>f.path),
  tests:['check','test'].map(command=>({command,executed:true,passed:true,exit_code:0})),status:'READY_FOR_REVIEW'};
 const passed=await deliveryResult({env,job:claimed,bridge:green,identity});
 assert.equal(passed?.decision,'AWAIT_EXACT_CI');
 for(const patch of [{candidate_sha:identity.sha},{tests:[]},{tests:green.tests.slice(1)},{applied_files:['different']},
  {tests:green.tests.map(t=>({...t,executed:false}))},{tests:green.tests.map(t=>({...t,exit_code:1}))}]){
  assert.equal(await deliveryResult({env,job:claimed,bridge:{...green,...patch},identity}),null);
 }
 const receipt=await deliveryResult({env,job:claimed,bridge,identity});
 assert.equal(receipt?.decision,'REPAIR_REAUTHORIZATION_REQUIRED');
 assert.equal(await deliveryResult({env,job:claimed,bridge,identity:{...identity,run_id:28}}),null);
 await db.prepare("UPDATE dev_bridge_state SET status='PAUSED' WHERE bridge_id='mel-autonomy-control'").run();
 assert.equal((await check(db,claimed,opts)).allowed,false);
 assert.equal(f.dispatches(),6);
 await db.prepare("UPDATE dev_bridge_state SET status='MAX_AUTONOMY' WHERE bridge_id='mel-autonomy-control'").run();
 await f.canonical.update(job.id,{status:'REPAIR_REQUIRED',result_json:{...claimed.result_json,dev_bridge:bridge,max2_delivery_result:receipt},
  tests_json:bridge.tests},{expected:claimed});
 if(legacy){
  const current=await read(),previous=current.result_json.max2_local_journal[0];
  const original=await db.prepare('SELECT plan_json,created_at FROM computer_commands WHERE id=?').bind(previous.commandId).first();
  await db.prepare("INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at) VALUES(?,?,?,?,?,?)")
   .bind('legacy-council',previous.deviceId,previous.sessionId,original.plan_json,'RUNNING',original.created_at).run();
  await f.canonical.update(job.id,{result_json:{...current.result_json,
   max2_delivery_result:{...receipt,decision:'ASK_LOCAL_COUNCIL'},
   max2_council_journal:[{...previous,nodeId:'max2-council-1',commandId:'legacy-council'}]}},{expected:current});
  await tick();
  assert.equal(f.dispatches(),6);
  assert.equal((await read()).status,'REPAIR_REQUIRED');
  await db.prepare("UPDATE computer_commands SET status='SUCCEEDED' WHERE id='legacy-council'").run();
 }
 if(heartbeat){
  const {releaseAutonomyRuntimeLease}=await import('../../src/evolution/autonomy-runtime-lease.js');
  await releaseAutonomyRuntimeLease({db,owner:f.lease});
  tick=heartbeat;
 }
 const log=[];
 const before=await read();
 for(let i=0;i<3;i++){
  const result=await tick();
  const after=await read();
  log.push([result.status,result.max2?.code,result.progress?.block_reason,after.status,f.dispatches()]);
  assert.equal(result.max2?.code||result.progress?.block_reason,'MAX2_REPAIR_REAUTHORIZATION_REQUIRED',JSON.stringify(log));
  assert.equal(after.status,'REPAIR_REQUIRED');
  assert.equal(f.dispatches(),6,'never dispatch a removed validation Council');
  assert.deepEqual(after.files_json,before.files_json);
  assert.deepEqual(after.result_json.max2_local_journal,before.result_json.max2_local_journal);
  assert.deepEqual(after.result_json.max2_delivery_result,before.result_json.max2_delivery_result);
  assert.deepEqual(after.result_json.max2_council_journal,before.result_json.max2_council_journal);
  assert.equal(after.result_json.max2_validation,undefined);
  assert.equal(await f.canonical.claimPrepared(job.id,opts),null);
  const evidence=result.max2?.repairEvidence;
  if(evidence?.kind==='MAX2_REPAIR_REVIEW_EVIDENCE_READY'){
   assert.equal(evidence.newTeacherReviewRequired,true);
   assert.equal(evidence.newOwnerGrantRequired,true);
   assert.equal(evidence.authorizationGranted,false);
  }
 }
 if(legacy){
  const terminal=await db.prepare("SELECT status FROM computer_commands WHERE id='legacy-council'").first();
  assert.equal(terminal.status,'SUCCEEDED','historical receipt remains intact');
 }
}
