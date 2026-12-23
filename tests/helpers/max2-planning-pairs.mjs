import test from 'node:test';
import assert from 'node:assert/strict';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';
import {signWorkDagCheckpoint} from '../../src/work/work-dag.js';

export async function inspectControlHistory(f,prior,read){
 const {inspectInterruptedPlan}=await import('../../src/evolution/max2-local-teacher-review.js');
 const inspect=()=>inspectInterruptedPlan({env:f.env,job:prior,policy:f.policy});
 const proof=await inspect();
 assert.ok(proof);
 assert.equal(proof.commands.length,5);
 const first=await f.db.prepare("SELECT result_json FROM computer_commands WHERE id='planned-0'").first();
 await f.db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id='planned-0'").run();
 assert.equal(await inspect(),null);
 await f.db.prepare("UPDATE computer_commands SET result_json=? WHERE id='planned-0'").bind(first.result_json).run();
 assert.ok(await inspect());
 assert.deepEqual(await read(),prior);
}
export async function parkControlHistory(f,prior,read,ownerTick=null){
 const {parkInterruptedPlan}=await import('../../src/evolution/max2-incomplete-code.js');
 let historic;
 if(ownerTick){
  historic=await f.db.prepare("SELECT * FROM computer_commands WHERE id='historic'").first();
  assert.equal(historic.status,'RUNNING');
  const r=prior.result_json.max2_local_journal.at(-1);
  const slot={schema:'mel.ai.remote-receipt/v1',status:'SETTLED',dispatch_phase:'DISPATCHING',
   session_id:r.sessionId,plan_sha256:r.planDigest,
   receipt:{command_id:r.commandId,device_id:r.deviceId,action:'sovereignty.ai.invoke',deadline_at:r.deadlineAt},
   diagnosis:{command_id:r.commandId,device_id:r.deviceId,outcome:'FAILED'}};
  await f.db.prepare("UPDATE mel_sovereignty_runtime_state SET state_json=? WHERE id='companion-ai-prevalidation:remote-receipt'").bind(JSON.stringify(slot)).run();
  const {createMax2OwnerActionRequest}=await import('../../src/evolution/max2-owner-action-request.js');
  const pending=createMax2OwnerActionRequest(prior,'skip');
  assert.ok(pending);
  await f.canonical.update(prior.id,{result_json:{...prior.result_json,max2_owner_action_request:pending}},{expected:prior});
  prior=await read();
 }
 await f.db.prepare("UPDATE computer_devices SET metadata=json_set(metadata,'$.engine_heartbeat_at',?,'$.local_compute_telemetry.observed_at',?) WHERE id='pc-1'")
  .bind(Date.now(),Date.now()).run();
 const attempt=()=>parkInterruptedPlan({env:f.env,job:prior,runtimeLeaseOwner:f.lease,...(ownerTick?{ownerAction:'skip'}:{})});
 const first=await f.db.prepare("SELECT result_json FROM computer_commands WHERE id='planned-0'").first();
 const batch=f.db.batch;
 let raced=false;
 f.db.batch=async commands=>{
  if(commands.length===3){
   raced=true;
   await f.db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id='planned-0'").run();
  }
  return batch.call(f.db,commands);
 };
 try{assert.equal(await attempt(),null);assert.ok(raced);}
 finally{f.db.batch=batch;await f.db.prepare("UPDATE computer_commands SET result_json=? WHERE id='planned-0'").bind(first.result_json).run();}
 assert.deepEqual(await read(),prior);
 if(ownerTick){
  const device=await f.db.prepare("SELECT metadata FROM computer_devices WHERE id='pc-1'").first();
  await f.db.prepare("UPDATE computer_devices SET metadata=json_set(metadata,'$.remote_access_enabled',json('false')) WHERE id='pc-1'").run();
  assert.equal((await ownerTick()).max2.code,'MAX2_OWNER_ACTION_PENDING');
  assert.deepEqual(await read(),prior);
  await f.db.prepare("UPDATE computer_devices SET metadata=? WHERE id='pc-1'").bind(device.metadata).run();
 }
 const result=ownerTick?(await ownerTick()).max2:await attempt();
 assert.equal(result?.kind,ownerTick?'LOCAL_TEACHER_OWNER_ACTION':'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(result));
 const saved=await read();
 assert.equal(saved.status,ownerTick?'QUEUED':'PLANNING');
 const archive=await f.db.prepare('SELECT metadata_json FROM dev_bridge_state WHERE bridge_id=?').bind(saved.result_json.max2_control_interruption.archive).first();
 assert.deepEqual(JSON.parse(archive.metadata_json).job,JSON.parse(JSON.stringify(prior)));
 assert.equal(f.dispatches(),2);
 if(ownerTick)assert.deepEqual(await f.db.prepare("SELECT * FROM computer_commands WHERE id='historic'").first(),historic);
}

export function planningPairFixture({planInputs,rotatedApproval,fixture}){
async function completedPlans(f,j,variant){
 const expired=variant==='next-expired';
 const control=variant==='next-control';
 if(expired)variant=args=>expiredSecond(args,null,'COMPANION_SOVEREIGNTY_TIMEOUT');
 if(control)variant=({db,journal})=>db.prepare("UPDATE computer_commands SET error_code='SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED',result_json='{\"outputs\":[]}' WHERE id=?").bind(journal[1].commandId).run();
 const {WorkDagRunner,workMissionReceipt}=await import('../../src/work/work-dag.js');
 const {dag,ops,messages,deviceId,shape}=await planInputs(f,j);
 const journal=[];
 let saved;
 const store={save:async d=>saved=await signWorkDagCheckpoint(d),load:async()=>saved};
 const runner=new WorkDagRunner({store,executors:{TASK:async node=>{
  const i=journal.length,op=ops[i],created=Date.now()-6000+2000*i,deadline=created+110000;
  const prefix=expired||control||variant==='next'?'next-':'';
  const commandId=prefix+'planned-'+i,sessionId=prefix+'session-'+i;
  const payload={model:op.model,model_digest:op.modelDigest,messages,max_tokens:f.policy.modelSpecs[i].outputLimit,
   local_only:true,temperature:0,required_compute_profile:'light',owner_inference_deadline_ms:deadline,...shape};
  const plan=JSON.stringify({schema:'mel.sovereignty.local-command/v1',owner_authorized:true,internal_executor:true,
   steps:[{id:'sovereignty-1',action:'sovereignty.ai.invoke',payload}]});
  const result=JSON.stringify({outputs:[{action:'sovereignty.ai.invoke',backend:'ollama-localhost',network_scope:'localhost-only',
   ollama_cloud_disabled:true,model:op.model,model_digest:op.modelDigest,text:Array.isArray(variant)?variant[i]:'synthetic local response '+i,
   done_reason:variant==='truncated'&&i===1?'length':'stop'}]});
  const resultDigest=await planSha256(result);
  await f.db.prepare('INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at,claimed_at,finished_at,result_json) VALUES(?,?,?,?,?,?,?,?,?)')
   .bind(commandId,deviceId,sessionId,plan,variant==='running'&&i===1?'RUNNING':'SUCCEEDED',created,created+10,created+1000,
    variant==='modified'&&i===1?result+' ':result).run();
  journal.push({schema:'mel.max2.local-receipt/v1',operationId:op.operationId,nodeId:node.id,deviceId,commandId,sessionId,
   leaseOwner:f.lease,planDigest:await planSha256(plan),deadlineAt:deadline});
  if(i===1&&typeof variant==='function'){
   await f.db.prepare("UPDATE computer_commands SET status='FAILED',error_code='SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE',result_json=NULL WHERE id=?").bind(commandId).run();
   throw Object.assign(Error('pending review'),{code:'WORK_DAG_DEFERRED'});
  }
  return {artifacts:[{type:'MAX2_RECEIPT',lane:'LOCAL_ONLY',receiptId:op.operationId,resultDigest}],resultDigest};
 }}});
 let work;
 if(typeof variant==='function'){
  const checkpoint=await runner.run(dag,{maxSteps:1});
  await assert.rejects(runner.run(checkpoint,{maxSteps:1,deferIdempotent:true}),{code:'WORK_DAG_DEFERRED'});
  work=saved;
  assert.deepEqual(work.audit.map(r=>r.event),['WORK_DAG_CREATED','WORK_NODE_STARTED','WORK_NODE_COMPLETED','WORK_DAG_YIELDED_FOR_RESUME','WORK_NODE_STARTED']);
  assert.deepEqual(work.nodes.map(n=>n.status),['COMPLETED','RUNNING']);
  await variant({work,journal,db:f.db});
 }else{
  work=await runner.run(dag,{maxSteps:variant==='partial'?1:2});
  if(variant!=='partial')assert.equal((await workMissionReceipt(work)).status,'COMPLETED');
 }
 if(variant==='duplicate')journal[1].commandId=journal[0].commandId;
 if(variant==='tamper')work.goal='changed';
 const extra=variant==='implementation'?{max2_implementation_intent:{}}:variant==='proposal'?{implementation_proposal:{status:'READY'}}:{};
 await f.canonical.update(j.id,{result_json:{...j.result_json,...extra,work_dag:work,max2_local_journal:journal}},{expected:j});
 return {work,journal};
}
const configuration=v=>({runtimeGenerated:true,correctedPrompt:true,paired:v===6,proofTask:v===7,planningVersion:v});
for(const code of ['SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE','SOVEREIGNTY_AI_OWNER_AUTHORITY_REVOKED','SOVEREIGNTY_AI_OWNER_AUTHORITY_CHECK_UNAVAILABLE','SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED'])
for(const v of [5,6,7])test('mixed plan V'+v+' '+code+' retains both receipts and requires a new review after a terminal second reply',()=>fixture(async f=>{
 let history;
 const {out,job}=await rotatedApproval(f,{mutate:async(f,j)=>{history=await completedPlans(f,j,({db})=>db.prepare("UPDATE computer_commands SET error_code=? WHERE id='planned-1'").bind(code).run());}});
 assert.equal(out?.kind,'LOCAL_TEACHER_STALE_ARCHIVED',JSON.stringify(out));
 assert.equal(out.releaseAuthorized,false);
 assert.equal(out.cloudFallbackAllowed,false);
 assert.equal(job.status,'QUEUED');
 const [archive]=job.result_json.max2_local_planning_archive;
 assert.equal(archive.schema,'mel.max2.interrupted-pair-archive/v1');
 assert.deepEqual(archive.workDag,history.work);
 assert.deepEqual(archive.localJournal,history.journal);
 assert.deepEqual(archive.proofs.map(p=>p.status),['SUCCEEDED','FAILED']);
 assert.equal(archive.proofs[1].errorCode,code);
 if(code==='SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED'){
  assert.equal(archive.proofs[1].cpuAbort,true);
  assert.equal(archive.proofs[1].replaySafe,false);
 }
 assert.equal(archive.proofs[0].resultDigest,history.work.nodes[0].result.resultDigest);
 assert.equal(job.result_json.work_dag,null);
 assert.equal(job.result_json.teacher_bridge,null);
 assert.equal(job.result_json.implementation_proposal,undefined);
 assert.equal(f.dispatches(),1);
 assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,3);
},configuration(v)));
test('mixed plan retains the active checkpoint on STOP, absent or invalid terminal evidence and prior approval',async()=>{
 for(const [name,mutate,options={}] of [
  ['stop',null,{stop:true}],['same worker',null,{sameWorker:true}],['grant',null,{rotate:false}],
  ['first tampered',({db})=>db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id='planned-0'").run()],
  ['local consent',({db})=>db.prepare("UPDATE computer_commands SET error_code='SOVEREIGNTY_AI_LOCAL_CONSENT_REVOKED' WHERE id='planned-1'").run()],
  ['cpu partial',({db})=>db.prepare("UPDATE computer_commands SET error_code='SOVEREIGNTY_AI_LOCAL_CPU_TARGET_EXCEEDED',result_json='{}' WHERE id='planned-1'").run()],
  ['failure type',({db})=>db.prepare("UPDATE computer_commands SET error_code='OTHER' WHERE id='planned-1'").run()],
  ['session',({db})=>db.prepare("UPDATE computer_commands SET session_id='other' WHERE id='planned-1'").run()],
  ['unresolved',({db})=>db.prepare("UPDATE computer_commands SET status='RUNNING',finished_at=NULL WHERE id='planned-1'").run()],
  ['not claimed',({db})=>db.prepare("UPDATE computer_commands SET claimed_at=NULL WHERE id='planned-1'").run()],
  ['overlap',({db})=>db.prepare("UPDATE computer_commands SET created_at=(SELECT created_at FROM computer_commands WHERE id='planned-0') WHERE id='planned-1'").run()],
  ['same command',({journal})=>{journal[1].commandId=journal[0].commandId;}],
  ['first digest',({journal})=>{journal[0].planDigest='0'.repeat(64);}],
  ['second digest',({journal})=>{journal[1].planDigest='0'.repeat(64);}],
  ['different node',({journal})=>{journal[1].nodeId='max2-plan-1';}],
  ['no execution log',async({work})=>{
   work.audit.splice(2,1);Object.assign(work,await signWorkDagCheckpoint(work));
  }],
  ['DAG changed',({work})=>{work.goal='changed';}],
 ]){
  await fixture(async f=>{
   const {out,job}=await rotatedApproval(f,{...options,mutate:async(f,j)=>completedPlans(f,j,mutate||(()=>{}))});
   assert.equal(out,null,name);
   assert.equal(job.status,'TEACHER_APPROVED',name);
   assert.equal(job.result_json.max2_local_journal.length,2,name);
   assert.equal(job.result_json.work_dag.status,'RUNNING',name);
   assert.equal(f.dispatches(),1,name);
  },configuration(7));
 }
});

for(const [field,sql,complete] of [
 ['owner intent',"UPDATE dev_bridge_state SET metadata_json=json_remove(metadata_json,'$.max2_one_click_intent') WHERE bridge_id='mel-autonomy-control'",true],
 ['job purpose',"UPDATE dev_jobs SET goal='different purpose'",true],
 ['job scope',"UPDATE dev_jobs SET optional_context='{}'",true],
 ['Teacher result',"UPDATE computer_commands SET result_json='null' WHERE id NOT IN ('planned-0','planned-1')"],
 ['first output',"UPDATE computer_commands SET result_json='{}' WHERE id='planned-0'"],
 ['second status',"UPDATE computer_commands SET status='RUNNING',finished_at=NULL WHERE id='planned-1'"],
 ['second failure',"UPDATE computer_commands SET error_code=NULL WHERE id='planned-1'"],
 ['second session',"UPDATE computer_commands SET session_id='other' WHERE id='planned-1'"],
 ['second claim',"UPDATE computer_commands SET claimed_at=NULL WHERE id='planned-1'"],
 ['completed pair',"UPDATE computer_commands SET plan_json='{}' WHERE id='planned-1'",true],
]){
 test('changed '+field+' at archive commit preserves the previous checkpoint',()=>fixture(async f=>{
  let raced=false;
  const {out,job}=await rotatedApproval(f,{mutate:async(f,j)=>{
   await completedPlans(f,j,complete?undefined:()=>{});
   const before=f.db.prepare.bind(f.db);
   f.db.prepare=statement=>{
    if(!raced&&statement.startsWith('UPDATE dev_jobs SET'))raced=before(sql).runSync().meta.changes===1;
    return before(statement);
   };
  }});
  assert.equal(raced,true);
  assert.notEqual(out?.advanced,true);
  assert.equal(job.status,'TEACHER_APPROVED');
  assert.equal(job.result_json.max2_local_planning_archive,undefined);
  assert.equal(job.result_json.max2_local_journal.length,2);
  assert.equal(job.result_json.work_dag.status,complete?'COMPLETED':'RUNNING');
  assert.equal(f.dispatches(),1);
 },configuration(7)));
}

// Use the real pair checkpoint. Both models must be tied to the same input.
// Only the second pending row crosses the executor's absolute deadline.
async function expiredSecond({work,journal,db},fault,code){
 const receipt=journal[1], now=Date.now();
 for(const event of work.audit)event.at-=125000;
 work.created_at-=125000;
 for(const [i,r] of journal.entries()){
  const row=await db.prepare("SELECT plan_json FROM computer_commands WHERE id=?").bind(r.commandId).first();
  const plan=JSON.parse(row.plan_json);
  const created=now-120000+i*3000;
  r.deadlineAt=created+110000;
  plan.steps[0].payload.owner_inference_deadline_ms=r.deadlineAt;
  const raw=JSON.stringify(plan);
  r.planDigest=await planSha256(raw);
  await db.prepare('UPDATE computer_commands SET plan_json=?,created_at=?,claimed_at=?,finished_at=?,error_code=? WHERE id=?')
   .bind(raw,created,i&&fault!=='claimed'?null:created+1,i?r.deadlineAt-(fault==='early'?1:0):created+1000,
    i?code:null,r.commandId).run();
 }
 Object.assign(work,await signWorkDagCheckpoint(work));
 if(fault==='nonempty')await db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id=?").bind(receipt.commandId).run();
 if(fault==='first')await db.prepare("UPDATE computer_commands SET result_json='{}' WHERE id=?").bind(journal[0].commandId).run();
 if(fault==='digest')receipt.planDigest='0'.repeat(64);
}
for(const version of [5,6,7]){
 test('claimed plan deadline on second calculation preserves the completed answer V'+version,()=>fixture(async f=>{
  const code='SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED';
  const {job,results}=await rotatedApproval(f,{observers:8,mutate:(f,j)=>completedPlans(f,j,args=>expiredSecond(args,'claimed',code))});
  assert.equal(results.filter(r=>r?.advanced===true).length,1);
  assert.equal(job.status,'QUEUED');
  const [a]=job.result_json.max2_local_planning_archive;
  assert.deepEqual(a.proofs.map(x=>x.status),['SUCCEEDED','FAILED']);
  assert.equal(a.proofs[0].resultDigest,a.workDag.nodes[0].result.resultDigest);
  assert.equal(a.proofs[1].deadlineAfterClaim,true);
  assert.equal(a.proofs[1].replaySafe,false);
  assert.equal(a.proofs[1].errorCode,code);
  assert.equal(f.dispatches(),1);
 },configuration(version)));
}
for(const v of [5,6,7])for(const code of ['COMPANION_SOVEREIGNTY_TIMEOUT','COMPANION_PERIODIC_RECEIPT_EXPIRED']){
 test('expired second plan after release preserves first receipt V'+v+' '+code,()=>fixture(async f=>{
  const {job,results}=await rotatedApproval(f,{observers:8,mutate:(f,j)=>completedPlans(f,j,args=>expiredSecond(args,null,code))});
  assert.equal(results.filter(r=>r?.advanced===true).length,1);
  assert.equal(job.status,'QUEUED');
  const [a]=job.result_json.max2_local_planning_archive;
  assert.deepEqual(a.proofs.map(x=>x.status),['SUCCEEDED','FAILED']);
  assert.equal(a.proofs[0].resultDigest,a.workDag.nodes[0].result.resultDigest);
  assert.equal(a.proofs[1].expiredBeforeClaim,true);
  assert.equal(a.proofs[1].replaySafe,false);
  assert.equal(a.proofs[1].errorCode,code);
  assert.equal(a.proofs[1].claimedAt,null);
  assert.equal(f.dispatches(),1);
 },configuration(v)));
}
for(const fault of ['claimed','early','nonempty','digest','first','cancelled','same','stop']){
 test('expired second plan refuses '+fault,()=>fixture(async f=>{
  const code=fault==='cancelled'?'COMPANION_SOVEREIGNTY_CANCELLED':'COMPANION_SOVEREIGNTY_TIMEOUT';
  const {out,job}=await rotatedApproval(f,{sameWorker:fault==='same',stop:fault==='stop',
   mutate:(f,j)=>completedPlans(f,j,args=>expiredSecond(args,fault,code))});
  assert.notEqual(out?.advanced,true);
  assert.equal(job.status,'TEACHER_APPROVED');
  assert.equal(job.result_json.max2_local_journal.length,2);
  assert.equal(f.dispatches(),1);
 },configuration(6)));
}
return completedPlans;
}
