import assert from 'node:assert/strict';
import {tryAcquireAutonomyRuntimeLease} from '../../src/evolution/autonomy-runtime-lease.js';
import {makeMax2OneClickIntent} from '../../src/evolution/max2-one-click-policy.js';
import {reinspectExhaustedCoreTeacher} from '../../src/evolution/max2-resume-parked-teacher.js';
import {teacherCpuGuard as cpuGuard} from '../../src/evolution/max2-teacher-cpu-receipt.js';

// Keep the main regression file within the same full-file read limit
// enforced for CORE when it inspects its own Teacher incident contract.
export async function awaitCandidateRelease({f,fresh,tick,control,opts}){
 const {env,db}=f;
  const pending=await f.canonical.get(fresh.id);
  assert.equal(pending.result_json.teacher_bridge.request.target_sha,opts.workerSha);
  for(let i=0;i<22;i++){
   const waiting=await tick();
   assert.equal(waiting.max2?.code,'MAX2_LOCAL_TEACHER_RELEASE_PENDING',JSON.stringify(waiting.max2));
   assert.equal(waiting.advanced,false);
   assert.equal(waiting.progress.waiting_external,true);
   assert.equal(waiting.max2.cloudFallbackAllowed,false);
   assert.equal(waiting.max2.releaseAuthorized,false);
  }
  assert.equal(f.dispatches(),0);
  assert.deepEqual(await f.canonical.get(fresh.id),pending);
  const now=Date.now(),head=opts.workerSha;
  const aligned={...control,reason:'owner-candidate-package-18',updated_at:now,owner_control_version:now,launch_approved_sha:head,
   max2_candidate_authorization:{...control.max2_candidate_authorization,run:18,workerSha:head,ownerControlVersion:now}};
  aligned.max2_one_click_intent=makeMax2OneClickIntent(f.policy,aligned,now);
  await db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'")
   .bind(now,JSON.stringify(aligned)).run();
  Object.assign(env,{MEL_DEPLOYED_GIT_SHA:head,MEL_CANONICAL_CANDIDATE_SHA:head});
  const resumed=await tick();
  assert.equal(resumed.max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(resumed.max2));
  const approved=await f.canonical.get(fresh.id);
  assert.equal(approved.status,'TEACHER_APPROVED');
  assert.equal(approved.result_json.max2_local_teacher_receipts[0].identity.workerSha,head);
  assert.equal(approved.result_json.max2_local_teacher_receipts[0].identity.ownerControlVersion,now);
  assert.equal((await tick()).max2?.kind,'MAX2_DAG_PREPARED');
  assert.equal(f.dispatches(),1);
}

export async function reviewAfterCpuStops({f,fresh,tick,pressureMode,sampleCpu}){
 const {env,db}=f;
  Object.assign(env,pressureMode);
  const read=()=>f.canonical.get(fresh.id);
  const clock=Date.now;
  let time=clock();
  try{
   for(let i=1;i<=3;i++){
    const attempt=await tick();
    assert.equal(attempt.max2?.code,i===3?'MAX2_LOCAL_TEACHER_RETRY_LIMIT':'MAX2_LOCAL_TEACHER_CPU_COOLDOWN',JSON.stringify(attempt.max2));
    assert.equal(f.dispatches(),i);
    const paused=await tick();
    assert.equal(paused.max2?.code,'MAX2_LOCAL_TEACHER_CPU_COOLDOWN',JSON.stringify(paused.max2));
    assert.equal(f.dispatches(),i);
    time+=121000;
    Date.now=()=>time;
    f.lease='core-reinspection-'+i;
    assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:f.lease,now:time})).acquired,true);
    await sampleCpu(f,time,12);
   }
   const before=await read();
   const advance=await tick();
   assert.equal(advance.max2?.code,'MAX2_TEACHER_CPU_REINSPECTION_QUEUED',JSON.stringify(advance.max2));
   assert.equal((await read()).status,'PLANNING');
   assert.equal((await tick()).max2?.kind,'TEACHER_REQUEST_QUEUED');
   const compact=await read();
   assert.equal(compact.result_json.teacher_bridge.request.spec.local_teacher_reinspection,'compact-feedback-v1');
   assert.notEqual(compact.result_json.teacher_bridge.request.request_id,before.result_json.teacher_bridge.request.request_id);
   assert.deepEqual(compact.result_json.max2_local_teacher_retry_archive,before.result_json.max2_local_teacher_retry_archive);
   assert.equal(f.dispatches(),3);
   const answer=await tick();
   assert.equal(answer.max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED',JSON.stringify(answer.max2));
   assert.equal((await read()).status,'TEACHER_APPROVED');
   assert.equal((await tick()).max2?.kind,'MAX2_DAG_PREPARED');
   assert.equal(f.dispatches(),4);
  }finally{Date.now=clock;}
}

export async function checkCpuRecovery({f,badPlan,old,read,fetchImpl,pressureMode,sampleCpu,whenHead}){
 const {env,db}=f,r=old.result_json,archive=r.max2_local_teacher_retry_archive;
   // An interrupted model call consumed an attempt. Only the original
   // command row and a fresh, quiet CPU sample allow a shorter review.
   const id=badPlan==='EXHAUST_CPU_EARLY'?archive[0].receipt.commandId:r.max2_local_teacher_receipts[0].commandId;
   const update=value=>db.prepare("UPDATE computer_commands SET error_code=?,result_json=? WHERE id=?")
    .bind('SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED',value,id).run();
   await update('{"outputs":[]}');
   const inspect=()=>reinspectExhaustedCoreTeacher({env,job:old,runtimeLeaseOwner:f.lease,fetchImpl});
   assert.equal(await inspect(),null,'opt-in is mandatory');
   Object.assign(env,pressureMode);
   const clock=Date.now;
   try{
    assert.equal((await inspect())?.code,'MAX2_LOCAL_TEACHER_CPU_COOLDOWN');
    const t=clock()+121000;
    Date.now=()=>t;
    f.lease='core-cpu-recovery';
    assert.equal((await tryAcquireAutonomyRuntimeLease({db,owner:f.lease,now:t})).acquired,true);
    await sampleCpu(f,t,63);
    assert.equal((await inspect())?.code,'MAX2_LOCAL_TEACHER_CPU_COOLDOWN');
    await sampleCpu(f,t,12);
    await update('{"outputs":[{}]}');
    assert.equal(await inspect(),null);
    await update('{"outputs":[]}');
    assert.deepEqual(await read(),old);
    const priorId=archive[1].receipt.commandId;
    const setPrior=value=>db.prepare('UPDATE computer_commands SET result_json=? WHERE id=?').bind(value,priorId).run();
    await setPrior('{"outputs":[1]}');
    assert.equal(await inspect(),null,'a different claimed response must not be discarded');
    await setPrior('null');
    if(badPlan==='EXHAUST_CPU_STOP'||badPlan==='EXHAUST_CPU_RACE'){
     whenHead(async()=>{
      if(badPlan==='EXHAUST_CPU_STOP')
       await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.paused',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
      else await update('{"outputs":[1]}');
     });
     assert.equal(await inspect(),null);
     assert.deepEqual(await read(),old);
     assert.equal(f.dispatches(),3);
     return;
    }
    const results=await Promise.all(Array.from({length:6},inspect));
    assert.equal(results.filter(x=>x?.advanced).length,1);
    assert.equal(results.find(x=>x?.advanced).code,'MAX2_TEACHER_CPU_REINSPECTION_QUEUED');
    const queued=await read();
    assert.equal(queued.status,'PLANNING');
    assert.equal(queued.result_json.teacher_reinspection.reason,'CPU_GUARD');
    assert.equal(queued.result_json.teacher_reinspection.strategy,'compact-feedback-v1');
    assert.deepEqual(queued.result_json.max2_local_teacher_retry_archive,archive);
    assert.deepEqual(queued.result_json.max2_local_teacher_receipts,r.max2_local_teacher_receipts);
    assert.equal(f.dispatches(),3);
   }finally{Date.now=clock;}
}

// A candidate may change while the PC is busy, after the approval but
// before the first plan. Never spend the signed intent on a known old head.
export async function changedAfterApproval({scenario,f,approved,control,tick,opts,move,interleave}){
 const {db,env}=f;
 const read=()=>f.canonical.get(approved.id);
 const state=async()=>JSON.parse((await db.prepare("SELECT metadata_json FROM dev_bridge_state WHERE bridge_id='mel-autonomy-control'").first()).metadata_json);
 const before=await state();
 assert.ok(before.max2_one_click_intent);
 const race=scenario==='APPROVED_HEAD_RACE';
 const offline=scenario==='APPROVED_HEAD_OFFLINE';
 const stop=scenario==='APPROVED_HEAD_STOP';
 const head='7'.repeat(40);
 if(race||stop){
  let reads=0;
  interleave(async()=>{
   if(++reads===1&&stop)await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.paused',json('true'),'$.owner_stopped',json('true')) WHERE bridge_id='mel-autonomy-control'").run();
   if(reads===2&&race)opts.workerSha=head;
  });
 }else if(offline)move('offline');
 else opts.workerSha=head;
 for(let i=0;i<(scenario==='APPROVED_HEAD_ROTATE'?22:1);i++){
  const step=await tick();
  assert.equal(step.advanced,false);
  if(!stop)assert.equal(step.max2?.code,offline?'MAX2_LOCAL_APPROVED_HEAD_UNCONFIRMED':'MAX2_LOCAL_APPROVED_RELEASE_PENDING',JSON.stringify(step.max2));
  assert.equal(f.dispatches(),1);
  assert.deepEqual(await read(),approved);
 }
 if(stop){
  const stopped=await state();
  assert.equal(stopped.owner_stopped,true);
  assert.deepEqual(stopped.max2_one_click_intent,before.max2_one_click_intent);
  return;
 }
 if(!race)assert.deepEqual(await state(),before);
 if(scenario!=='APPROVED_HEAD_ROTATE'){
  move(false);
  opts.workerSha=before.launch_approved_sha;
  const aligned=await tick();
  assert.equal(aligned.max2?.kind,'MAX2_DAG_PREPARED',JSON.stringify(aligned.max2));
  assert.equal(f.dispatches(),1);
  return;
 }
 const now=Date.now();
 const aligned={...control,reason:'owner-candidate-package-18',updated_at:now,owner_control_version:now,launch_approved_sha:head,
   max2_candidate_authorization:{...control.max2_candidate_authorization,run:18,workerSha:head,ownerControlVersion:now}};
 aligned.max2_one_click_intent=makeMax2OneClickIntent(f.policy,aligned,now);
 await db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'")
  .bind(now,JSON.stringify(aligned)).run();
 Object.assign(env,{MEL_DEPLOYED_GIT_SHA:head,MEL_CANONICAL_CANDIDATE_SHA:head});
 assert.equal((await tick()).max2?.kind,'LOCAL_TEACHER_STALE_ARCHIVED');
 assert.equal((await read()).status,'PLANNING');
 assert.equal((await tick()).max2?.kind,'TEACHER_REQUEST_QUEUED');
 assert.equal(f.dispatches(),1);
 assert.equal((await tick()).max2?.kind,'LOCAL_TEACHER_REVIEW_RECORDED');
 const [prior,current]= (await read()).result_json.max2_local_teacher_receipts;
 assert.deepEqual(prior,approved.result_json.max2_local_teacher_receipts[0]);
 assert.equal(current.identity.workerSha,head);
 assert.notEqual(current.commandId,prior.commandId);
 assert.equal((await tick()).max2?.kind,'MAX2_DAG_PREPARED');
 assert.equal(f.dispatches(),2);
}

// A mission can cross several releases before the first plan is even
// submitted. Keep the eight-entry active bound and retain every receipt.
export async function fullTeacherHistory({f,approved,control,tick,opts,scenario}){
 const {db,env}=f,read=()=>f.canonical.get(approved.id);
 const receipts=[...approved.result_json.max2_local_teacher_receipts];
 for(let n=1;n<=9;n++){
  const head=n.toString(16).repeat(40),now=Date.now();
  const next={...control,reason:'owner-candidate-package-'+(17+n),updated_at:now,owner_control_version:now,launch_approved_sha:head,
   max2_candidate_authorization:{...control.max2_candidate_authorization,run:17+n,workerSha:head,ownerControlVersion:now}};
  next.max2_one_click_intent=makeMax2OneClickIntent(f.policy,next,now);
  await db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'")
   .bind(now,JSON.stringify(next)).run();
  Object.assign(env,{MEL_DEPLOYED_GIT_SHA:head,MEL_CANONICAL_CANDIDATE_SHA:head});
  opts.workerSha=head;
  if(n===8&&scenario!=='HISTORY_ROLL'){
   const prior=await read(),last=receipts.at(-1),prepare=db.prepare.bind(db);
   let fired=false;
   if(scenario==='HISTORY_GAP'){
    await prepare("UPDATE dev_jobs SET result_json=json_remove(result_json,'$.teacher_bridge_history[0]') WHERE id=?")
     .bind(prior.id).run();
   }else{
    db.prepare=sql=>{
     if(!fired&&sql.startsWith('UPDATE dev_jobs SET')&&sql.includes('computer_commands')){
      const stmt=scenario==='HISTORY_STOP'?
        prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.owner_stopped',json('true')) WHERE bridge_id='mel-autonomy-control'"):
        prepare("UPDATE computer_commands SET result_json='null' WHERE id=?").bind(last.commandId);
      fired=stmt.runSync().meta.changes===1;
     }
     return prepare(sql);
    };
   }
   const snapshot=await read();
   assert.notEqual((await tick()).advanced,true);
   if(scenario!=='HISTORY_GAP')assert.ok(fired);
   assert.deepEqual(await read(),snapshot);
   assert.equal(f.dispatches(),n);
   return;
  }
  for(const kind of ['LOCAL_TEACHER_STALE_ARCHIVED','TEACHER_REQUEST_QUEUED','LOCAL_TEACHER_REVIEW_RECORDED']){
   const step=await tick();
   assert.equal(step.max2?.kind,kind,n+' '+kind+' '+JSON.stringify(step.max2));
  }
  const r=(await read()).result_json,live=r.max2_local_teacher_receipts,archived=r.teacher_bridge_history;
  assert.equal(live.length,Math.min(n+1,8));
  assert.equal(archived.length,n);
  const latest=live.at(-1);
  assert.equal(latest.identity.workerSha,head);
  assert.ok(!receipts.some(h=>h.commandId===latest.commandId));
  receipts.push(latest);
  for(const receipt of receipts){
   const evidence=[...live,...archived.map(h=>h.local_teacher_receipt)].filter(v=>v?.requestId===receipt.requestId);
   assert.deepEqual(evidence,[receipt]);
  }
  assert.equal(f.dispatches(),n+1);
 }
 const done=await tick();
 assert.equal(done.max2?.kind,'MAX2_DAG_PREPARED',JSON.stringify(done.max2));
 assert.equal(f.dispatches(),10);
}
