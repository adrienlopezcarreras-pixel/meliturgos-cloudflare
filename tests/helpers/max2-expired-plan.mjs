import test from 'node:test';
import assert from 'node:assert/strict';
import {planSha256} from '../../src/portability/atomic-dispatch.mjs';
import {signWorkDagCheckpoint} from '../../src/work/work-dag.js';

export function registerExpiredPlanTests({fixture,rotatedApproval,failedPlan}){
 const options={runtimeGenerated:true,correctedPrompt:true,paired:true,planningVersion:6};
 const native='SOVEREIGNTY_AI_LOCAL_DEADLINE_EXPIRED';
 const expiry='COMPANION_SOVEREIGNTY_TIMEOUT';
 async function checkpoint(f,j,{code=expiry,change='',late=false}={}){
  const {dag,journal}=await failedPlan(f,j);
  const target=journal[0],created=Date.now()-115000;
  const row=await f.db.prepare('SELECT plan_json FROM computer_commands WHERE id=?').bind(target.commandId).first();
  const plan=JSON.parse(row.plan_json);
  target.deadlineAt=created+110000;
  plan.steps[0].payload.owner_inference_deadline_ms=target.deadlineAt;
  const raw=JSON.stringify(plan);
  target.planDigest=await planSha256(raw);
  dag.created_at=created-20;
  dag.audit=[{event:'WORK_DAG_CREATED',at:created-20},{event:'WORK_NODE_STARTED',node_id:'max2-plan-1',kind:'TASK',attempt:1,at:created-10}];
  if(change==='history')dag.audit.pop();
  if(change==='digest')target.planDigest='0'.repeat(64);
  await f.db.prepare("UPDATE computer_commands SET error_code=?,claimed_at=?,created_at=?,finished_at=?,plan_json=?,result_json=? WHERE id=?")
   .bind(code,change==='claimed'?created+1:change==='after'?target.deadlineAt:code===native&&change!=='missing'?created+98400:null,
    change==='invalid creation'?0:change==='creation after deadline'?target.deadlineAt+1:created,target.deadlineAt+(change==='future'?86400000:change==='early'?-1:code===native?329:0),raw,
    change==='result'?'{"outputs":[{"text":"partial"}]}':code===native?'{"outputs":[]}':null,target.commandId).run();
  const current=await f.canonical.get(j.id);
  const work=await signWorkDagCheckpoint(dag);
  await f.canonical.update(j.id,{result_json:{...current.result_json,work_dag:work,max2_local_journal:journal}},{expected:current});
  if(late){
   const before=f.db.prepare.bind(f.db);
   let raced=false;
   f.db.prepare=sql=>{
    if(!raced&&sql.startsWith('UPDATE dev_jobs SET'))raced=before("UPDATE computer_commands SET claimed_at=created_at WHERE id='failed-plan-1'").runSync().meta.changes===1;
    return before(sql);
   };
  }
 }
 for(const v of [5,6,7]){
  test('claimed plan deadline retires an empty native failure exactly once V'+v,()=>fixture(async f=>{
   const {job,results}=await rotatedApproval(f,{observers:8,mutate:(f,j)=>checkpoint(f,j,{code:native})});
   assert.equal(results.filter(r=>r?.advanced===true).length,1);
   assert.equal(job.status,'QUEUED');
   const [archive]=job.result_json.max2_local_planning_archive;
   assert.equal(archive.proof.deadlineAfterClaim,true);
   assert.equal(archive.proof.expiredBeforeClaim,undefined);
   assert.equal(archive.proof.errorCode,native);
   assert.equal(archive.proof.replaySafe,false);
   assert.ok(archive.proof.claimedAt<archive.localJournal[0].deadlineAt);
   assert.equal(f.dispatches(),1);
  },{...options,planningVersion:v,paired:v===6,proofTask:v===7}));
 }
 for(const change of ['invalid creation','creation after deadline','missing','early','future','after','result','history','digest','stop','same','race']){
  test('claimed plan deadline rejects '+change,()=>fixture(async f=>{
   const {job,out}=await rotatedApproval(f,{sameWorker:change==='same',stop:change==='stop',
    mutate:(f,j)=>checkpoint(f,j,{code:native,change,late:change==='race'})});
   assert.notEqual(out?.advanced,true);
   assert.equal(job.status,'TEACHER_APPROVED');
   assert.equal(job.result_json.max2_local_planning_archive,undefined);
   assert.equal(f.dispatches(),1);
  },options));
 }
 for(const code of [expiry,'COMPANION_PERIODIC_RECEIPT_EXPIRED']){
  test('expired pending first plan retains terminal evidence once and dispatches nothing '+code,()=>fixture(async f=>{
   const {job,results}=await rotatedApproval(f,{observers:8,mutate:(f,j)=>checkpoint(f,j,{code})});
   assert.equal(results.filter(r=>r?.advanced===true).length,1);
   const r=job.result_json;
   assert.equal(job.status,'QUEUED');
   assert.equal(r.teacher_bridge,null);
   assert.equal(r.work_dag,null);
   assert.equal(r.max2_local_planning_archive.length,1);
   const {proof}=r.max2_local_planning_archive[0];
   assert.equal(proof.expiredBeforeClaim,true);
   assert.equal(proof.replaySafe,false);
   assert.equal(proof.errorCode,code);
   assert.equal(proof.claimedAt,null);
   assert.equal(r.teacher_bridge_history.at(-1).stale_reason,'PLANNING_FIRST_COMMAND_EXPIRED_WORKER_AND_OWNER_ROTATED');
   assert.equal(f.dispatches(),1);
   assert.equal((await f.db.prepare('SELECT COUNT(*) AS n FROM computer_commands').first()).n,2);
  },options));
 }
 for(const [name,extra,rotation] of [
  ['invalid creation',{change:'invalid creation'}],['creation after deadline',{change:'creation after deadline'}],['claimed',{change:'claimed'}],['future',{change:'future'}],['early',{change:'early'}],['result',{change:'result'}],
  ['missing event',{change:'history'}],['digest',{change:'digest'}],['race',{late:true}],
  ['cancellation',{code:'COMPANION_SOVEREIGNTY_CANCELLED'}],['unknown',{code:expiry+'_UNKNOWN'}],
  ['same Worker',{},{sameWorker:true}],['same grant',{},{rotate:false}],['STOP',{},{stop:true}]
 ]){
  test('expired first plan stays intact on '+name,()=>fixture(async f=>{
   const {job,out}=await rotatedApproval(f,{...rotation,mutate:(f,j)=>checkpoint(f,j,extra)});
   assert.notEqual(out?.advanced,true);
   assert.equal(job.status,'TEACHER_APPROVED');
   assert.equal(job.result_json.max2_local_planning_archive,undefined);
   assert.equal(job.result_json.max2_local_journal.length,1);
   assert.equal(f.dispatches(),1);
   if(extra.late)assert.ok((await f.db.prepare("SELECT claimed_at FROM computer_commands WHERE id='failed-plan-1'").first()).claimed_at>0);
  },options));
 }
}
