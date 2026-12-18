import test from 'node:test';
import assert from 'node:assert/strict';
import { runAutonomyRuntimeTick } from '../src/evolution/autonomy-runtime-core.js';
import { AUTONOMY_RUNTIME_LEASE_KEY } from '../src/evolution/autonomy-runtime-lease.js';
import { AutonomySupervisor } from '../src/evolution/autonomy-supervisor.js';
import { buildAutonomyActivity, describeJob } from '../src/evolution/autonomy-activity.js';
import { sqliteD1 } from './helpers/sqlite-d1.mjs';
import { D1DevJobRepository } from '../src/dev/d1-dev-job-repository.js';
import { createGen2Runtime } from '../src/core/orchestrator/gen2-runtime.js';
import { flattenRoadmap } from '../src/roadmap/master-roadmap.js';
import { computeRoadmapTruth, ROADMAP_TRUTH_WINDOW_MS } from '../src/roadmap/roadmap-truth.js';
import { withRuntimeRecertification, executeRuntimeRecertification, isAcceptedRuntimeRecertificationJob } from '../src/roadmap/runtime-recertification.js';
import { CANONICAL_LEARNING_BENCHMARK_SUITE } from '../src/evaluation/benchmarks.js';

const id='MEL-EVOL-03', capability='evolution.proof-loop.verify';
const sha='a'.repeat(40), other='b'.repeat(40);
const item=flattenRoadmap().find(row=>row.id===id);
const actor={owner:'mel-autonomy',permissions:[]};

async function fixture(t,{enabled=true}={}) {
  const DB=sqliteD1({maintenanceFence:true});t.after(()=>DB.close());
  await DB.prepare('CREATE TABLE audit_logs(id INTEGER PRIMARY KEY,timestamp INTEGER,action TEXT,path TEXT,details_json TEXT,client_ip TEXT,user_agent TEXT,request_method TEXT,response_status INTEGER,error_message TEXT,duration_ms INTEGER,created_at INTEGER)').run();
  await DB.prepare('INSERT INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)')
    .bind('mel-autonomy-control',Date.now(),enabled?'MAX_AUTONOMY':'PAUSED',JSON.stringify({paused:!enabled,max_autonomy:enabled,owner_control_version:1})).run();
  const repository=new D1DevJobRepository(DB);
  const raw=await repository.create({id:'evolution-check',requested_by:'mel-autonomy',goal:item.title,
    optional_context:{roadmap_id:id,work_mode:'VERIFY_RUNTIME',source:'autonomy-supervisor'}});
  const job=await repository.update(raw.id,{status:'PLANNING'});
  const env={DB,MEL_DEPLOYED_GIT_SHA:sha};
  const truth=async(options={})=>(await computeRoadmapTruth(DB,[{items:[item]}],{deployedSha:sha,...options})).items[id];
  return {DB,env,job,repository,truth,run:options=>executeRuntimeRecertification(env,repository,job,options)};
}

test('MAX2 runs an isolated two-cycle repair, enforces the benchmark and rejects a no-op without any provider',async()=>{
  let calls=0;
  const deny=()=>{calls++;throw Error('UNEXPECTED_IO')};
  const {bus}=createGen2Runtime({env:{AI:{run:deny}},fetchImpl:deny});
  const results=await Promise.all(Array.from({length:16},()=>bus.execute(capability,{},actor)));
  for(const r of results){
    assert.equal(r.scope,'isolated');
    assert.match(r.source_sha,/^[a-f0-9]{40}$/);
    assert.equal(r.source_sha,results[0].source_sha);
    assert.equal(r.cycles,2);assert.equal(r.cases,CANONICAL_LEARNING_BENCHMARK_SUITE.length);
    assert.equal(r.unchanged_blocked,true);assert.equal(r.ok,true);
  }
  await assert.rejects(()=>bus.execute(capability,{edits:[]},actor));
  assert.equal(calls,0);
});

test('only a receipt bound to the deployed revision and its own durable event certifies the parent',async t=>{
  const f=await fixture(t);
  const [task,...extra]=withRuntimeRecertification([item],{available:true,items:{[id]:await f.truth()}});
  assert.equal(task.mode,'VERIFY_RUNTIME');assert.equal(task.verification_capability,capability);
  assert.equal(extra.length,0);
  const {bus}=createGen2Runtime({env:f.env});
  const direct=await bus.execute(capability,{},actor);
  assert.equal(direct.scope,'deployed');assert.equal(direct.source_sha,sha);
  assert.equal((await f.truth()).truth,'UNPROVEN');
  const result=await f.run();
  assert.equal(result.status,'VERIFIED',result.code);
  assert.ok(isAcceptedRuntimeRecertificationJob(result.job));
  const proof=result.job.result_json.runtime_recertification;
  assert.equal(proof.deployed_sha,sha);
  assert.equal(proof.external_acceptance_verified,false);
  const observed=await f.truth();
  assert.equal(observed.truth,'VERIFIED_LIVE');assert.equal(observed.proofs[0].deployed_sha,sha);
  assert.equal(observed.proofs[0].job_id,'evolution-check');
  assert.notEqual(observed.proofs[0].job_id,'mel-autonomy-roadmap-proof-mel-evol-03-e1796999434456-14');
  assert.equal(observed.proofs[0].proof_scope,'SOFTWARE_RUNTIME_RECERTIFICATION');
  assert.equal(observed.proofs[0].external_acceptance_verified,false);
  assert.equal((await f.truth({deployedSha:''})).truth,'UNPROVEN');
  assert.equal((await f.truth({deployedSha:'invalid'})).truth,'UNPROVEN');
  assert.equal((await f.truth({deployedSha:other})).truth,'UNPROVEN');
  assert.notEqual((await f.truth({now:Date.now()+ROADMAP_TRUTH_WINDOW_MS+1})).truth,'VERIFIED_LIVE');
  await f.DB.prepare("UPDATE audit_logs SET details_json=json_set(details_json,'$.event_id',?) WHERE id=?").bind(crypto.randomUUID(),proof.audit_id).run();
  assert.equal((await f.truth()).truth,'UNPROVEN');
});

test('missing deployment, owner stop and absent audit cannot authorize or certify a repair',async t=>{
  const paused=await fixture(t,{enabled:false});
  assert.equal((await paused.run()).code,'ROADMAP_RECERTIFICATION_OWNER_CONTROL');
  assert.equal((await paused.repository.get(paused.job.id)).status,'PLANNING');
  const f=await fixture(t);
  delete f.env.MEL_DEPLOYED_GIT_SHA;
  assert.equal((await f.run()).code,'ROADMAP_RECERTIFICATION_DEPLOYMENT_REQUIRED');
  const {bus}=createGen2Runtime({env:f.env});
  await assert.rejects(()=>bus.execute(capability,{},actor),{code:'EVOLUTION_PROOF_DEPLOYMENT_REQUIRED'});
  f.env.MEL_DEPLOYED_GIT_SHA=sha;
  const noAudit=await f.run({createRuntime:({env})=>createGen2Runtime({env,audit:async()=>{}})});
  assert.equal(noAudit.code,'ROADMAP_RECERTIFICATION_AUDIT_REQUIRED');
  assert.equal(isAcceptedRuntimeRecertificationJob(noAudit.job),false);
  assert.notEqual((await f.truth()).truth,'VERIFIED_LIVE');
});

test('a valid diagnostic from another deployment cannot be reused for this mission',async t=>{
  const f=await fixture(t);
  const result=await f.run({createRuntime:({env})=>createGen2Runtime({env:{...env,MEL_DEPLOYED_GIT_SHA:other}})});
  assert.equal(result.code,'EVOLUTION_PROOF_UNBOUND');
  assert.equal(isAcceptedRuntimeRecertificationJob(result.job),false);
  assert.equal((await f.truth()).truth,'UNPROVEN');
});

test('a release reopens the correction loop even with a recent valid receipt for its predecessor',async t=>{
  const f=await fixture(t);
  const old=await f.run();
  assert.equal(old.status,'VERIFIED');
  assert.equal((await f.truth()).truth,'VERIFIED_LIVE');
  const history=old.job.result_json.runtime_recertification;
  const env={...f.env,MEL_DEPLOYED_GIT_SHA:other};
  const snapshot=()=>computeRoadmapTruth(f.DB,[{items:[item]}],{deployedSha:other});
  const truth=await snapshot();
  assert.equal(truth.items[id].truth,'UNPROVEN');
  const roadmap=withRuntimeRecertification([item],truth);
  const supervisor=new AutonomySupervisor({repository:f.repository,roadmap});
  const state=await supervisor.state();
  assert.equal(state.completedIds.includes(id),false,'a prior deployment cannot close this verification');
  assert.equal(state.verifiedDependencyIds.includes(id),false);
  assert.equal(state.next?.id,id);
  assert.equal(state.next.mode,'VERIFY_RUNTIME');
  const pending=await supervisor.ensureNextJob();
  assert.equal(pending.created,true);
  assert.notEqual(pending.job.id,old.job.id);
  assert.equal(pending.job.optional_context.work_mode,'VERIFY_RUNTIME');
  assert.equal((await supervisor.ensureNextJob()).job.id,pending.job.id,'keep the single-flight reservation');
  const planning=await f.repository.update(pending.job.id,{status:'PLANNING'},{expected:pending.job});
  const verified=await executeRuntimeRecertification(env,f.repository,planning);
  assert.equal(verified.status,'VERIFIED',verified.code);
  const latest=await snapshot();
  assert.equal(latest.items[id].truth,'VERIFIED_LIVE');
  assert.equal(latest.items[id].proofs[0].job_id,pending.job.id);
  assert.deepEqual((await f.repository.get(old.job.id)).result_json.runtime_recertification,history);
  const fresh=new AutonomySupervisor({repository:f.repository,roadmap:withRuntimeRecertification([item],latest)});
  assert.equal((await fresh.state()).next,null);
  assert.equal((await fresh.ensureNextJob()).complete,true);
});

test('a lost audit event cannot keep the correction loop off the schedule or green in activity',async t=>{
  const f=await fixture(t);
  const old=await f.run();
  const receipt=old.job.result_json.runtime_recertification;
  const snapshot=()=>computeRoadmapTruth(f.DB,[{items:[item]}],{deployedSha:sha});
  const before=await snapshot();
  assert.equal(describeJob(old.job,Date.now(),before).pipeline.at(-1).done,true);
  await f.DB.prepare("UPDATE audit_logs SET details_json=json_set(details_json,'$.event_id',?) WHERE id=?").bind(crypto.randomUUID(),receipt.audit_id).run();
  const truth=await snapshot();
  assert.equal(truth.items[id].truth,'UNPROVEN');
  const description=describeJob(old.job,Date.now(),truth);
  assert.equal(description.pipeline.at(-1).done,false);
  assert.doesNotMatch(description.status_text,/validée avec reçu/);
  const roadmap=withRuntimeRecertification([item],truth);
  const state=await new AutonomySupervisor({repository:f.repository,roadmap}).state();
  assert.equal(state.next?.id,id);
  assert.equal(state.verifiedDependencyIds.includes(id),false);
});

for (const loseFreshAudit of [false,true]) test(loseFreshAudit
  ? 'MAX2 does not report completion when the fresh audit join fails after receipt persistence'
  : 'MAX2 renews an obsolete receipt once through the guarded local tick and updates activity',async t=>{
  const f=await fixture(t);
  const previous=await f.run();
  const env={...f.env,MEL_DEPLOYED_GIT_SHA:other,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',
    MEL_MAX2_RUNTIME_ENABLED:'true',MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true'};
  const activity=()=>buildAutonomyActivity(env,{repository:f.repository});
  const archived=await activity();
  assert.equal(archived.jobs.find(row=>row.id===previous.job.id).pipeline.at(-1).done,false);
  assert.ok(archived.passive_roadmap.items.some(row=>row.id===id));
  const at=Date.now(),expiry=at+120000,owner='max2-verified-restart';
  const record=(key,value,status,data)=>f.DB.prepare(
    'INSERT OR REPLACE INTO dev_bridge_state(bridge_id,last_seen,status,metadata_json) VALUES(?,?,?,?)'
  ).bind(key,value,status,JSON.stringify(data)).run();
  await record('mel-autonomy-control',at,'MAX_AUTONOMY',{paused:false,max_autonomy:true,owner_control_version:at,
    launch_approved_sha:other,launch_gate_digest:'c'.repeat(64),source:'owner-ui',updated_at:at});
  await record(AUTONOMY_RUNTIME_LEASE_KEY,expiry,'LEASED:'+owner,{kind:'AUTONOMY_RUNTIME_LEASE',expires_at:expiry});
  const truth=await computeRoadmapTruth(f.DB,[{items:[item]}],{deployedSha:other});
  const roadmap=withRuntimeRecertification([item],truth);
  const calls=[];
  const reject=()=>{calls.push('unexpected');throw Error('NO_PROVIDER_OR_FETCH')};
  env.MEL_TEACHER_COMPLETIONS_URL='https://metadata.invalid/completions.jsonl';
  const fetchImpl=async (url,options={})=>url===env.MEL_TEACHER_COMPLETIONS_URL && (options.method||'GET')==='GET'
    ? new Response('',{status:200}) : reject();
  // Fault injection is restricted to the disposable SQLite fixture. The
  // initial audit and the receipt write must succeed before the join fails.
  const prepare=f.DB.prepare.bind(f.DB);
  let failedReads=0;
  if (loseFreshAudit) f.DB.prepare=sql=>{
    if (sql.includes("JOIN audit_logs a ON a.id=json_extract(j.result_json,'$.runtime_recertification.audit_id')") &&
        prepare("SELECT COUNT(*) AS n FROM dev_jobs WHERE status='COMPLETED' AND json_valid(result_json) AND json_extract(result_json,'$.runtime_recertification.deployed_sha')=?").bind(other).allSync().results[0].n>0) {
      failedReads++;
      throw Error('TEST_FRESH_AUDIT_JOIN_UNAVAILABLE');
    }
    return prepare(sql);
  };
  let result;
  try {
    result=await runAutonomyRuntimeTick({...env,AI:{run:reject},MEL_CLOUD_AI:{run:reject}},
      {repository:f.repository,epochMs:0,runtimeLeaseOwner:owner,roadmap,fetchImpl});
  } finally { f.DB.prepare=prepare; }
  if (loseFreshAudit) {
    assert.ok(failedReads>0,'fault must occur after the new receipt is durable');
    assert.equal(result.advanced,false);
    assert.equal(result.progress.advanced,false);
    assert.deepEqual(result.progress.events,[]);
    assert.equal(result.progress.waiting_external,true);
    assert.equal(result.progress.block_reason,'ROADMAP_RECERTIFICATION_PROOF_RECHECK_REQUIRED');
    assert.equal(result.runtime_recertification.status,'BLOCKED');
    assert.equal(result.progress.active_jobs,0);
    assert.equal(result.max2.cloudFallbackAllowed,false);
    assert.equal(result.max2.releaseAuthorized,false);
    const durable=await f.repository.get(result.job.id);
    assert.equal(durable.status,'COMPLETED');
    assert.equal(durable.result_json.runtime_recertification.deployed_sha,other);
    assert.equal(durable.result_json.runtime_recertification.external_acceptance_verified,false);
    assert.equal((await f.repository.list()).length,2);
    assert.deepEqual(calls,[]);
    const restored=await computeRoadmapTruth(f.DB,[{items:[item]}],{deployedSha:other});
    assert.equal(restored.items[id].truth,'VERIFIED_LIVE');
    assert.equal(restored.items[id].proofs[0].job_id,durable.id);
    return;
  }
  assert.equal(result.runtime_recertification?.status,'VERIFIED',result.runtime_recertification?.code);
  assert.equal(result.job.result_json.runtime_recertification.deployed_sha,other);
  assert.equal(result.progress.next_roadmap_id,null);
  assert.equal(result.progress.completed_roadmap_items,1);
  assert.equal(result.max2.cloudFallbackAllowed,false);
  assert.equal(result.max2.releaseAuthorized,false);
  assert.deepEqual(calls,[]);
  const active=await activity();
  assert.equal(active.jobs.find(row=>row.id===previous.job.id).pipeline.at(-1).done,false);
  assert.equal(active.jobs.find(row=>row.id===result.job.id).pipeline.at(-1).done,true);
  assert.equal(active.passive_roadmap.items.some(row=>row.id===id),false);
  // The caller can retain a stale plan across a restart. A new tick must
  // reconcile the live receipt before trying to reserve the same work.
  await runAutonomyRuntimeTick({...env,AI:{run:reject},MEL_CLOUD_AI:{run:reject}},
    {repository:f.repository,epochMs:0,runtimeLeaseOwner:owner,roadmap,fetchImpl});
  assert.deepEqual(calls,[]);
  assert.equal((await f.repository.list()).length,2);
  await record(AUTONOMY_RUNTIME_LEASE_KEY,at-1,'RELEASED',{kind:'AUTONOMY_RUNTIME_LEASE',expires_at:at-1});
  const { runAutonomyRuntimeTick: restart }=await import('../src/evolution/autonomy-runtime.js');
  const resumed=await restart({...env,AI:{run:reject},MEL_CLOUD_AI:{run:reject}},
    {repository:f.repository,epochMs:0,roadmap,fetchImpl});
  assert.equal(resumed.pre_ensure?.created,false,resumed.status||resumed.progress?.block_reason);
  assert.deepEqual(calls,[]);
  // The outer scheduler may enqueue an unrelated periodic audit.
  const attempts=(await f.repository.list()).filter(row=>row.optional_context?.roadmap_id===id);
  assert.equal(attempts.length,2);
  assert.ok(attempts.every(row=>row.status==="COMPLETED"));
});
