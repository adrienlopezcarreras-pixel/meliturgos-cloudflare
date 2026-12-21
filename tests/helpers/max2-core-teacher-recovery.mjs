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

import {readMax2LocalCommandClaimFence} from '../../src/evolution/max2-local-command-fence.js';
import {retireStaleMax2LocalTeacherApproval} from '../../src/evolution/max2-local-teacher-review.js';

export const pairCases=['RESUME','STOP','SAME','OLD','LATE','LATE_HISTORY','LATE_REVIEW','RUNNING','OUTPUT','SESSION','ERROR','LEDGER',
 ...['INCOMPLETE','TEMPLATE','BUSY','STOP','CONTENT','GRANT','ALTERNATIVE','LEDGER_RACE','SNAPSHOT_RACE','RACE_0','RACE_1','RACE_2','RACE_3','RACE_4','RACE_5','RACE_6','RACE_7'].map(k=>'YIELD_'+k)]
 .map(n=>[false,'MAX2_LOCAL_TERMINAL_FAILURE','PAIR_'+n]);

// Controlled local outcomes after the real command and claim fences.
// Commands 2 and 3 echo the prompt, 5 is incomplete, 7 and 8 are fresh.
export async function pairReply({env,db,row,plan,dispatches,badPlan,job}){
 const fence=await readMax2LocalCommandClaimFence({env,row,plan,now:Date.now()});
 assert.ok(fence.ok&&fence.required);
 const claim=await db.prepare("SELECT id FROM computer_commands WHERE id=? AND device_id=? AND status='PENDING'"+fence.sql)
  .bind(row.id,row.device_id,...fence.bindings).first();
 assert.equal(claim?.id,row.id);
 const p=plan.steps[0].payload;
 assert.equal(p.local_only,true);
 assert.equal(p.schema_mode,undefined);
 const repeat=badPlan.startsWith('PAIR_YIELD_');
 const alternate=badPlan==='PAIR_YIELD_ALTERNATIVE';
 const refused=badPlan==='PAIR_YIELD_TEMPLATE'||badPlan.startsWith('PAIR_YIELD_RACE');
 if(dispatches===5||repeat&&!refused&&!alternate&&dispatches===7){
  await db.prepare("UPDATE computer_commands SET status='FAILED',error_code='SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE',claimed_at=created_at,finished_at=?,result_json=? WHERE id=?")
   .bind(Date.now(),'{"outputs":[]}',row.id).run();
  return;
 }
 const source=job.result_json.teacher_bridge.request.spec.local_focus.ranges[0].path;
 const text=JSON.stringify({DECISION:'IMPLEMENT',FICHIERS:source,CHANGEMENTS:dispatches<4||refused||alternate&&dispatches===7?'<fix cause>':'Detect stale receipts',
  REUTILISATION:'Reuse admission checks',TESTS:'Reject stale receipts',RISQUES:'Stale plan',ROLLBACK:'Revert change',
  CRITERES_DE_FIN:'Regression passes',LIVE_CHECKS:''});
 const output={outputs:[{action:'sovereignty.ai.invoke',backend:'ollama-localhost',network_scope:'localhost-only',
  ollama_cloud_disabled:true,model:p.model,model_digest:p.model_digest,text}]};
 await db.prepare("UPDATE computer_commands SET status='SUCCEEDED',claimed_at=created_at,finished_at=?,result_json=? WHERE id=?")
  .bind(Date.now(),JSON.stringify(output),row.id).run();
}

export async function afterPair({f,badPlan,approved,opts,tick,fetchImpl}){
 const {db,canonical,control,env}=f;
 const {runAutonomyRuntimeTick}=await import('../../src/evolution/autonomy-runtime-core.js');
 const read=()=>canonical.get(approved.id);
 const cycle=()=>runAutonomyRuntimeTick(env,{repository:canonical,epochMs:0,runtimeLeaseOwner:f.lease,fetchImpl,
  roadmap:[{id:'GEN2-17',status:'PLANNED',title:'Another',priority:'P0'}]});
 const expect=async kind=>{
  const out=await cycle();
  assert.equal(out.max2?.kind,kind,JSON.stringify(out.max2||out.progress));
 };
 const rotate=async n=>{
  const head=String(n).repeat(40),now=Date.now();
  const c={...control,reason:'owner-candidate-package-'+(18+n),updated_at:now,owner_control_version:now,launch_approved_sha:head,
   max2_candidate_authorization:{...control.max2_candidate_authorization,run:18+n,workerSha:head,ownerControlVersion:now}};
  c.max2_one_click_intent=makeMax2OneClickIntent(f.policy,c,now);
  await db.prepare("UPDATE dev_bridge_state SET last_seen=?,metadata_json=? WHERE bridge_id='mel-autonomy-control'")
   .bind(now,JSON.stringify(c)).run();
  Object.assign(env,{MEL_DEPLOYED_GIT_SHA:head,MEL_CANONICAL_CANDIDATE_SHA:head});
  opts.workerSha=head;
  return now;
 };
 assert.equal((await tick()).max2.kind,'MAX2_DAG_PREPARED');
 assert.equal((await tick()).max2.kind,'MAX2_DAG_STEP_PERSISTED');
 assert.equal((await tick()).max2.code,'MAX2_INCIDENT_PLAN_TEMPLATE');
 const first=await read();
 const pair=first.result_json.max2_local_journal;
 assert.equal(pair.length,2);
 await rotate(7);
 await expect('LOCAL_TEACHER_STALE_ARCHIVED');
 await expect('TEACHER_REQUEST_QUEUED');
 await expect('LOCAL_TEACHER_REVIEW_RECORDED');
 await expect('MAX2_DAG_PREPARED');
 await cycle();
 const interrupted=await read(),j=interrupted.result_json;
 assert.equal(j.work_dag.nodes[0].status,'RUNNING');
 assert.equal(j.max2_local_journal.length,1);
 const id=j.max2_local_journal[0].commandId;
 assert.equal((await db.prepare('SELECT error_code FROM computer_commands WHERE id=?').bind(id).first()).error_code,
  'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE');
 for(let i=0;i<2;i++){
  const out=await cycle();
  assert.equal(out.advanced,false);
  assert.equal(out.max2.code,'MAX2_LOCAL_PLAN_RESULT_INCOMPLETE');
  assert.equal(out.max2.releaseAuthorized,false);
 }
 assert.equal(f.dispatches(),5);
 assert.deepEqual(await read(),interrupted);
 const version=await rotate(badPlan==='PAIR_SAME'?7:8);
 const changes={
  PAIR_STOP:"UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.paused',1) WHERE bridge_id='mel-autonomy-control'",
  PAIR_LEDGER:"UPDATE mel_error_ledger SET repairs=repairs+1 WHERE job_id=?",
  PAIR_OLD:"UPDATE computer_commands SET result_json='{}' WHERE id=?",
  PAIR_RUNNING:"UPDATE computer_commands SET status='RUNNING',finished_at=NULL WHERE id=?",
  PAIR_SESSION:"UPDATE computer_commands SET session_id='other' WHERE id=?",
  PAIR_OUTPUT:"UPDATE computer_commands SET result_json='{}' WHERE id=?",
  PAIR_ERROR:"UPDATE computer_commands SET error_code='UNKNOWN' WHERE id=?"
 };
 if(changes[badPlan]){
  const st=db.prepare(changes[badPlan]);
  await (badPlan==='PAIR_STOP'?st:st.bind(badPlan==='PAIR_OLD'?pair[0].commandId:badPlan==='PAIR_LEDGER'?approved.id:id)).run();
 }
 if(badPlan!=='PAIR_RESUME'&&!badPlan.startsWith('PAIR_YIELD_')){
  const repo=canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:version});
  let raced=false;
  const update=repo.update.bind(repo);
  if(badPlan.startsWith('PAIR_LATE'))repo.update=async(...args)=>{
   raced=true;
   const target=badPlan==='PAIR_LATE_HISTORY'?pair[0].commandId:
    badPlan==='PAIR_LATE_REVIEW'?first.result_json.teacher_bridge.review.provenance.command_id:id;
   await db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id=?").bind(target).run();
   return update(...args);
  };
  const out=await retireStaleMax2LocalTeacherApproval({env,job:interrupted,repository:repo,runtimeLeaseOwner:f.lease});
  if(badPlan.startsWith('PAIR_LATE'))assert.ok(raced);
  assert.notEqual(out?.advanced,true);
  assert.deepEqual(await read(),interrupted);
  assert.equal(f.dispatches(),5);
  return;
 }
 await expect('LOCAL_TEACHER_STALE_ARCHIVED');
 const saved=(await read()).result_json;
 assert.equal(saved.max2_local_planning_archive.length,2);
 assert.deepEqual(saved.max2_local_planning_archive[0].localJournal,pair);
 assert.deepEqual(saved.max2_local_planning_archive[1].localJournal,j.max2_local_journal);
 assert.equal(saved.max2_local_planning_archive[1].proof.errorCode,'SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE');
 assert.deepEqual(saved.max2_local_teacher_receipts,j.max2_local_teacher_receipts);
 assert.equal(f.dispatches(),5);
 await expect('TEACHER_REQUEST_QUEUED');
 const spec=(await read()).result_json.teacher_bridge.request.spec;
 assert.equal(spec.local_incident_format,'fields-v3');
 assert.deepEqual(spec.local_incident_questions,['TEMPLATE']);
 await expect('LOCAL_TEACHER_REVIEW_RECORDED');
 await expect('MAX2_DAG_PREPARED');
 if(badPlan.startsWith('PAIR_YIELD_')){
  return repeatAfterReinspection({f,badPlan,rotate,cycle,read,approved,first,interrupted});
 }
 await expect('MAX2_DAG_STEP_PERSISTED');
 await cycle();
 const fresh=(await read()).result_json;
 assert.equal(fresh.work_dag.status,'COMPLETED');
 assert.equal(fresh.max2_local_journal.length,2);
 assert.equal(f.dispatches(),8);
 assert.equal(new Set([...pair,...j.max2_local_journal,...fresh.max2_local_journal].map(x=>x.commandId)).size,5);
}

// A third plan that is unusable must yield to the first sweep. The next
// owner grant cannot replay an old command or adopt the old Teacher.
async function repeatAfterReinspection({f,badPlan,rotate,cycle,read,approved,first,interrupted}){
 const {db,env,canonical}=f;
 const mode=badPlan.slice('PAIR_YIELD_'.length);
 const paired=mode==='TEMPLATE'||mode.startsWith('RACE_');
 await cycle();
 if(mode==='ALTERNATIVE'){
  await cycle();
  const ready=await read();
  assert.equal(ready.result_json.work_dag.status,'COMPLETED');
  assert.equal(ready.result_json.max2_local_journal.length,2);
  assert.equal(f.dispatches(),8);
  const version=await rotate(9);
  const repository=canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:version});
  const result=await retireStaleMax2LocalTeacherApproval({env,job:ready,repository,runtimeLeaseOwner:f.lease});
  assert.notEqual(result?.code,'MAX2_LOCAL_PLAN_DEFERRED');
  assert.notEqual((await read()).status,'QUEUED');
  assert.equal(f.dispatches(),8);
  return;
 }
 if(paired)assert.equal((await cycle()).max2.code,'MAX2_INCIDENT_PLAN_TEMPLATE');
 const held=await read(),last=held.result_json;
 const rows=[first,interrupted,held].flatMap(({result_json:r})=>[
  r.teacher_bridge.review.provenance.command_id,...r.max2_local_journal.map(c=>c.commandId)]);
 assert.equal(new Set(rows).size,paired?8:7);
 for(let i=0;i<2;i++){
  const out=await cycle();
  assert.equal(out.max2.code,paired?'MAX2_INCIDENT_PLAN_TEMPLATE':'MAX2_LOCAL_PLAN_RESULT_INCOMPLETE');
  assert.equal(out.advanced,false);
 }
 assert.deepEqual(await read(),held);
 const version=await rotate(mode==='GRANT'?8:9);
 if(mode==='BUSY')await db.prepare("UPDATE computer_commands SET status='RUNNING',finished_at=NULL WHERE id=?").bind(rows.at(-1)).run();
 if(mode==='CONTENT')await db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id=?").bind(rows.at(-1)).run();
 if(mode==='STOP')await db.prepare("UPDATE dev_bridge_state SET metadata_json=json_set(metadata_json,'$.paused',1) WHERE bridge_id='mel-autonomy-control'").run();
 if(mode.startsWith('RACE_')||mode.endsWith('_RACE')){
  const repo=canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:version});
  const update=repo.update.bind(repo);
  let raced=false;
  repo.update=async(...args)=>{
   raced=true;
   if(mode==='LEDGER_RACE')await db.prepare("UPDATE mel_error_ledger SET repairs=repairs+1 WHERE job_id=?").bind(approved.id).run();
   else if(mode==='SNAPSHOT_RACE')await db.prepare("UPDATE mel_error_repair_snapshot SET request_json=request_json||' '").run();
   else await db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id=?").bind(rows[Number(mode.at(-1))]).run();
   return update(...args);
  };
  const out=await retireStaleMax2LocalTeacherApproval({env,job:held,repository:repo,runtimeLeaseOwner:f.lease});
  assert.equal(raced,true);
  assert.notEqual(out?.kind,'LOCAL_TEACHER_STALE_ARCHIVED');
  assert.deepEqual(await read(),held);
 }else if(!['INCOMPLETE','TEMPLATE'].includes(mode)){
  const repo=canonical.scopeAutonomyRuntimeWrites({owner:f.lease,controlVersion:version});
  const out=await retireStaleMax2LocalTeacherApproval({env,job:held,repository:repo,runtimeLeaseOwner:f.lease});
  assert.notEqual(out?.kind,'LOCAL_TEACHER_STALE_ARCHIVED');
  assert.deepEqual(await read(),held);
 }else{
  const out=await cycle();
  assert.equal(out.max2?.code,'MAX2_LOCAL_PLAN_DEFERRED',JSON.stringify(out.max2));
  assert.equal(out.advanced,false);
  assert.equal(out.max2.releaseAuthorized,false);
  const {max2Decision}=await import('../../src/evolution/max2-coordination.js');
  const decision=max2Decision(out.max2.code);
  assert.equal(decision.replay,false);
  assert.match(decision.message,/reçus.*second passage/);
  assert.equal(out.progress.active_jobs,0);
  const saved=await read(),r=saved.result_json;
  assert.equal(saved.status,'QUEUED');
  assert.equal(saved.id,approved.id);
  assert.equal(r.autonomy_queue_pass.round,2);
  assert.equal(r.autonomy_queue_pass.passive,true);
  assert.equal(r.max2_local_planning_archive.length,3);
  assert.deepEqual(r.max2_local_planning_archive.slice(0,2),last.max2_local_planning_archive);
  assert.deepEqual(r.max2_local_planning_archive[2].localJournal,last.max2_local_journal);
  assert.deepEqual(r.max2_local_teacher_receipts,last.max2_local_teacher_receipts);
  assert.equal(r.teacher_bridge,null);
  assert.equal(r.work_dag,null);
  assert.deepEqual(r.max2_local_journal,[]);
  const next=await cycle();
  assert.ok(next.progress?.job_id&&next.progress.job_id!==approved.id,JSON.stringify(next.progress));
  assert.equal(next.max2?.kind,'TEACHER_REQUEST_QUEUED');
  assert.equal((await canonical.get(next.progress.job_id)).optional_context.roadmap_id,'GEN2-17');
  assert.deepEqual((await read()).result_json.max2_local_planning_archive,r.max2_local_planning_archive);
 }
 assert.equal(f.dispatches(),rows.length);
}
