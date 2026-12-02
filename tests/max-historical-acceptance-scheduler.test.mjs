import test from 'node:test';
import assert from 'node:assert/strict';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { AutonomySupervisor, listAutonomySchedulerJobs } from '../src/evolution/autonomy-supervisor.js';
import { flattenRoadmap } from '../src/roadmap/master-roadmap.js';
import { createRoadmapCodeAcceptance, isAcceptedRoadmapCodeJob } from '../src/roadmap/roadmap-code-acceptance.js';

async function fixture({ hideInHistory = true } = {}) {
 const DB=sqliteD1(),repo=new D1DevJobRepository(DB);
 const roadmap=flattenRoadmap(),parent=roadmap.find(r=>r.id==='MEL-FOUNDER-02'),child=roadmap.find(r=>r.id==='MEL-MANIFEST-01');
 let job=await repo.create({id:'old-accepted-parent',requested_by:'mel-autonomy',goal:parent.title,
  optional_context:{roadmap_id:parent.id,roadmap_contract_revision:parent.contract_revision}});
 const files=[...parent.code_paths,...parent.test_paths].map(path=>({path,content:'large private implementation '.repeat(5000)}));
 await repo.update(job.id,{status:'COMPLETED',files_json:files});job=await repo.get(job.id);
 const sha='a'.repeat(40),branch='candidate/mel-clean-autonomy';
 const record={candidate_sha:sha,candidate_branch:branch,ci_run_id:42};
 const ci={verified:true,workflow:'full-candidate-ci',head_sha:sha,head_branch:branch,run_id:42,conclusion:'success'};
 const proof=createRoadmapCodeAcceptance(job,record,ci);
 await repo.update(job.id,{result_json:{roadmap_code_acceptance:proof,autonomy_completion:{status:'VERIFIED',candidate_sha:sha,candidate_branch:branch,ci,
  mel_implementation:{verified:true,providers_attempted:2},mentor_learning:{private_payload:'should not load '.repeat(5000)}}}});
 await DB.prepare('UPDATE dev_jobs SET created_at=1000,updated_at=1001 WHERE id=?').bind(job.id).run();
 for(let i=0;i<(hideInHistory?105:0);i++)await repo.create({id:'newer-ui-row-'+i,requested_by:'professor',goal:'unrelated interface row'});
 return {DB,repo,parent,child};
}

test('verified parent beyond 100 UI rows unlocks its child without reopening the delivered parent',async()=>{
 const f=await fixture();try{
  assert.equal((await f.repo.list()).some(j=>j.id==='old-accepted-parent'),false);
  const state=await new AutonomySupervisor({repository:f.repo,roadmap:[f.parent,f.child]}).state();
  assert.ok(state.verifiedDependencyIds.includes(f.parent.id));
  assert.ok(state.completedIds.includes(f.parent.id));
  assert.equal(state.next.id,f.child.id);
  assert.equal((await f.repo.get('old-accepted-parent')).status,'COMPLETED');
 }finally{f.DB.close();}
});

test('history lookup remains compact and validates the original receipt instead of loading code or private learning',async()=>{
 const f=await fixture();try{
  const jobs=await listAutonomySchedulerJobs(f.repo);
  const accepted=jobs.find(j=>j.id==='old-accepted-parent');
  assert.ok(accepted);assert.equal(isAcceptedRoadmapCodeJob(accepted),true);
  assert.ok(JSON.stringify(accepted).length<6000);
  assert.doesNotMatch(JSON.stringify(accepted),/large private implementation|should not load/);
 }finally{f.DB.close();}
});

test('wrong SHA and explicit regression still prevent historical acceptance from unlocking dependencies',async()=>{
 const f=await fixture();try{
  const job=await f.repo.get('old-accepted-parent');
  await f.repo.update(job.id,{result_json:{...job.result_json,autonomy_completion:{...job.result_json.autonomy_completion,ci:{...job.result_json.autonomy_completion.ci,head_sha:'b'.repeat(40)}}}});
  const state=await new AutonomySupervisor({repository:f.repo,roadmap:[f.parent,f.child]}).state();
  assert.ok(!state.verifiedDependencyIds.includes(f.parent.id));
  await f.repo.update(job.id,{result_json:job.result_json});
  const regressed=await new AutonomySupervisor({repository:f.repo,roadmap:[{...f.parent,status:'REGRESSED'},f.child]}).state();
  assert.ok(!regressed.verifiedDependencyIds.includes(f.parent.id));
 }finally{f.DB.close();}
});

test('a reset changes the active queue but does not erase an unchanged independently verified software receipt',async()=>{
 const f=await fixture({ hideInHistory:false });try{
  assert.ok((await f.repo.list()).some(j=>j.id==='old-accepted-parent'));
  const state=await new AutonomySupervisor({repository:f.repo,roadmap:[f.parent,f.child],epochMs:2000}).state();
  assert.ok(state.verifiedDependencyIds.includes(f.parent.id));
  assert.ok(state.completedIds.includes(f.parent.id));
  assert.equal(state.next.id,f.child.id);
 }finally{f.DB.close();}
});

test('compact history never coerces forged numeric/string trust flags or accepts malformed file scopes',async()=>{
 const f=await fixture();try{
  const original=await f.repo.get('old-accepted-parent');
  for(const [field,value] of [['verified',1],['verified','true'],['providers_attempted','2'],['providers_attempted',1]]){
   const result=structuredClone(original.result_json);
   result.autonomy_completion.mel_implementation[field]=value;
   await f.repo.update(original.id,{result_json:result});
   const compact=(await f.repo.listAutonomyAcceptanceJobs()).find(j=>j.id===original.id);
   assert.equal(isAcceptedRoadmapCodeJob(compact),false);
   assert.equal(compact.result_json.autonomy_completion.mel_implementation[field],value);
  }
  await f.repo.update(original.id,{result_json:original.result_json,files_json:['malformed-scope']});
  assert.equal(isAcceptedRoadmapCodeJob((await f.repo.listAutonomyAcceptanceJobs())[0]),false);
 }finally{f.DB.close();}
});

test('activity reset hides the old mission card while retaining truthful catalog and next-mission eligibility',async()=>{
 const f=await fixture();try{
  const {buildAutonomyActivity}=await import('../src/evolution/autonomy-activity.js');
  await f.DB.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)').bind('activity-list-epoch',2000,'RESET','{}').run();
  const activity=await buildAutonomyActivity({DB:f.DB},{repository:f.repo});
  assert.ok(!activity.jobs.some(job=>job.id==='old-accepted-parent'));
  assert.ok(activity.passive_roadmap.items.some(item=>item.id===f.parent.id),
    'old software acceptance remains a prerequisite proof, not fresh runtime certification');
  const recertification=activity.passive_roadmap.items.find(item=>item.id===f.parent.id);
  assert.equal(recertification.proof_recipe_mission.id,'ROADMAP-PROOF-'+f.parent.id);
  assert.equal(activity.passive_roadmap.verification_source,'production_d1_audit');
  const child=activity.passive_roadmap.items.find(item=>item.id===f.child.id);
  assert.ok(!child.unmet_prerequisites.includes(f.parent.id));
  assert.ok(!activity.plan.next.some(item=>item.id===f.parent.id));
  assert.equal(activity.counts.active,0);
 }finally{f.DB.close();}
});

test('scheduler batches the same three projections and refreshes the snapshot after writes',async()=>{
 const f=await fixture();try{
  const active=await f.repo.create({id:'older-active-scheduler-row',requested_by:'mel-autonomy',goal:'active work',optional_context:{roadmap_id:'TEST-ACTIVE'}});
  await f.DB.prepare('UPDATE dev_jobs SET created_at=1002,updated_at=1003 WHERE id=?').bind(active.id).run();
  const recent=await f.repo.list(),running=await f.repo.listActiveAutonomyJobs(),accepted=await f.repo.listAutonomyAcceptanceJobs();
  assert.ok(!recent.some(j=>j.id===active.id));
  const baseline=new Map(accepted.map(j=>[j.id,j]));
  for(const j of recent)baseline.set(j.id,j);
  for(const j of running)baseline.set(j.id,j);
  const originalBatch=f.DB.batch.bind(f.DB);let batches=0;
  f.DB.batch=async statements=>{batches++;assert.equal(statements.length,3);return originalBatch(statements);};
  assert.deepEqual(await listAutonomySchedulerJobs(f.repo),[...baseline.values()]);
  assert.equal(batches,1);
  // Persisted updates cannot be hidden behind a previous batch.
  await f.DB.prepare('UPDATE dev_jobs SET status=? WHERE id=?').bind('TEACHER_APPROVED',active.id).run();
  const fresh=await listAutonomySchedulerJobs(f.repo);
  assert.equal(fresh.find(j=>j.id===active.id).status,'TEACHER_APPROVED');
  assert.equal(batches,2);
  assert.equal(isAcceptedRoadmapCodeJob(fresh.find(j=>j.id==='old-accepted-parent')),true);
 }finally{f.DB.close();}
});

test('missing batch result rows fall back to original scheduler reads, not empty proof',async()=>{
 const f=await fixture();try{
  f.DB.batch=async()=>[{success:true},{success:true},{success:true}];
  const jobs=await listAutonomySchedulerJobs(f.repo);
  assert.equal(isAcceptedRoadmapCodeJob(jobs.find(j=>j.id==='old-accepted-parent')),true);
 }finally{f.DB.close();}
});

test('raw scheduler batch is not accessible through activity or repair scopes',async()=>{
 const f=await fixture();try{
  const {currentAutonomyRepository}=await import('../src/evolution/autonomy-runtime-core.js');
  const {scopeRepairRepository}=await import('../src/evolution/autonomy-repair.js');
  assert.equal(typeof f.repo.listAutonomySchedulerSnapshot,'function');
  assert.equal(currentAutonomyRepository(f.repo,2000,{singleFlight:true}).listAutonomySchedulerSnapshot,undefined);
  assert.equal(scopeRepairRepository(f.repo,'old-accepted-parent').listAutonomySchedulerSnapshot,undefined);
 }finally{f.DB.close();}
});

test('scheduler batch preserves intentionally overridden view contracts',async()=>{
 const f=await fixture();try{
  const originalBatch=f.DB.batch.bind(f.DB);let batches=0;
  f.DB.batch=async statements=>{batches++;return originalBatch(statements);};
  for(const key of ['list','listActiveAutonomyJobs','listAutonomyAcceptanceJobs']){
   const scoped=Object.create(f.repo);
   scoped[key]=async()=>{throw Object.assign(Error('custom view failure'),{code:'CUSTOM_VIEW_FAILURE'});};
   assert.equal(await scoped.listAutonomySchedulerSnapshot(),null);
   await assert.rejects(listAutonomySchedulerJobs(scoped),{code:'CUSTOM_VIEW_FAILURE'});
  }
  assert.equal(batches,0);
  assert.ok((await listAutonomySchedulerJobs(f.repo)).some(j=>j.id==='old-accepted-parent'));
  assert.equal(batches,1);
 }finally{f.DB.close();}
});

test('MAX checks each immutable acceptance receipt once per state and rechecks on the next state',async()=>{
 const f=await fixture();try{
  const job=(await listAutonomySchedulerJobs(f.repo)).find(j=>j.id==='old-accepted-parent');
  const proof=job.result_json.roadmap_code_acceptance;
  let paths=proof.code_paths,reads=0;
  Object.defineProperty(proof,'code_paths',{enumerable:true,get(){reads++;return paths;}});
  const repository={list:async()=>[job],create:async()=>{throw new Error('read-only state must not create jobs');}};
  const supervisor=new AutonomySupervisor({repository,roadmap:[f.parent,f.child]});
  const first=await supervisor.state();
  assert.ok(first.completedIds.includes(f.parent.id));
  assert.ok(first.verifiedDependencyIds.includes(f.parent.id));
  assert.equal(first.next.id,f.child.id);
  assert.equal(reads,1);
  paths=['src/unapproved-path.js'];
  const second=await supervisor.state();
  assert.equal(reads,2,'no acceptance result survives into a later state');
  assert.ok(!second.completedIds.includes(f.parent.id));
  assert.ok(!second.verifiedDependencyIds.includes(f.parent.id));
 }finally{f.DB.close();}
});
