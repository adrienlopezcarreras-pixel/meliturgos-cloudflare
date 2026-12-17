import test from 'node:test';
import assert from 'node:assert/strict';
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
