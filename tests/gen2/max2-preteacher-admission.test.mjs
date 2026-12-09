import test from 'node:test';
import assert from 'node:assert/strict';
import { inspectMax2PreTeacherAdmission } from '../../src/evolution/max2-preteacher-admission.js';
import { AUTONOMY_RUNTIME_LEASE_KEY } from '../../src/evolution/autonomy-runtime-lease.js';
import { MAINTENANCE_FENCE_ID } from '../../src/maintenance/maintenance-gate.js';

const sha = 'a'.repeat(40);
const now = 100000;
function fixture() {
  const job = {id:'job-1',requested_by:'mel-autonomy',status:'PLANNING',updated_at:123};
  const raw = {paused:false,max_autonomy:true,owner_control_version:42,
    launch_approved_sha:sha,launch_gate_digest:'b'.repeat(64)};
  const state = {job:structuredClone(job), leaseOwner:'lease-1', leaseExpires:now+1000, maintenance:null,
    controlStatus:'MAX_AUTONOMY',controlReads:0,leaseReads:0,reads:0};
  const DB = {prepare(sql) {
    assert.match(sql,/^SELECT /);
    return {bind(id) { return {async first() {
      state.reads++;
      if(id==='mel-autonomy-control') {
        state.controlReads++;
        return {status:state.controlStatus,last_seen:42,metadata_json:JSON.stringify(raw)};
      }
      if(id===AUTONOMY_RUNTIME_LEASE_KEY) {
        state.leaseReads++;
        return {status:'LEASED:'+state.leaseOwner,last_seen:state.leaseExpires,
          metadata_json:JSON.stringify({kind:'AUTONOMY_RUNTIME_LEASE',expires_at:state.leaseExpires})};
      }
      assert.equal(id,MAINTENANCE_FENCE_ID);
      return state.maintenance;
    }}; }};
  }};
  const env = {DB,MEL_AUTONOMY_ENGINE:'MAX2_ONLY',MEL_MAX2_RUNTIME_ENABLED:'true',
    MEL_MAX2_LOCAL_RUNTIME_ENABLED:'true',MEL_DEPLOYED_GIT_SHA:sha};
  Object.defineProperties(env,{AI:{get(){throw Error('NO_AI');}},MEL_CLOUD_AI:{get(){throw Error('NO_CLOUD');}}});
  const args = {env,repository:{get:async()=>structuredClone(state.job)},job,
    runtimeLeaseOwner:'lease-1',now:()=>now};
  return {args,state,raw};
}

test('pre-Teacher admission is read-only and requires no implementation grant',async()=>{
  const {args,state}=fixture();
  const before=structuredClone(state.job);
  const r=await inspectMax2PreTeacherAdmission(args);
  assert.deepEqual(r,{allowed:true,code:'MAX2_PRETEACHER_PREPARATION_ONLY',
    executionPolicy:'LOCAL_ONLY',jobId:'job-1',jobRevision:123,workerSha:sha,
    ownerControlVersion:42,inferenceAllowed:false,developmentAllowed:false,releaseAuthorized:false});
  assert.equal(state.controlReads,2);assert.equal(state.leaseReads,2);
  assert.deepEqual(state.job,before);
});

test('flags, owner STOP, missing or wrong launch, lease and maintenance fail closed',async()=>{
  for(const change of [
    f=>delete f.args.env.MEL_MAX2_RUNTIME_ENABLED,
    f=>delete f.args.env.MEL_MAX2_LOCAL_RUNTIME_ENABLED,
    f=>delete f.args.env.MEL_AUTONOMY_ENGINE,
    f=>f.raw.paused=true,
    f=>f.raw.owner_stopped=true,
    f=>f.raw.max_autonomy=false,
    f=>f.raw.max2_release_reauthorization_required=true,
    f=>f.raw.max2_cutover={jobId:'another'},
    f=>f.raw.launch_approved_sha='c'.repeat(40),
    f=>delete f.raw.launch_gate_digest,
    f=>f.state.leaseOwner='different',
    f=>f.state.leaseExpires=now,
    f=>f.state.maintenance={status:'PAUSED'},
    f=>f.state.job.updated_at++,
    f=>f.state.job.status='TEACHER_APPROVED',
    f=>f.state.job.result_json={teacher_bridge:{status:'WAITING_TEACHER'}},
    f=>f.state.job.result_json={teacher_bridge:{status:'ANSWERED'}},
    f=>f.state.job.result_json={max2_local_journal:[{}]},
    f=>{f.args.job.status='QUEUED';f.state.job.status='QUEUED';},
    f=>{const c=new AbortController();c.abort();f.args.signal=c.signal;}
  ]) {
    const f=fixture();change(f);
    const r=await inspectMax2PreTeacherAdmission(f.args);
    assert.equal(r.allowed,false);
    assert.equal(r.inferenceAllowed,false);
    assert.equal(r.developmentAllowed,false);
    assert.equal(r.releaseAuthorized,false);
  }
});

test('STOP or lease loss during canonical job read cannot return admission',async()=>{
  for(const change of [f=>f.raw.owner_stopped=true,f=>f.state.leaseOwner='lost',
    f=>f.raw.owner_control_version++,f=>f.args.env.MEL_MAX2_LOCAL_RUNTIME_ENABLED='false']){
    const f=fixture();
    f.args.repository.get=async()=>{change(f);return structuredClone(f.state.job);};
    const r=await inspectMax2PreTeacherAdmission(f.args);
    assert.equal(r.allowed,false);
  }
});

test('explicit queue admission is distinct from preparation and never admits an old pending review',async()=>{
  const f=fixture();f.args.job.status='QUEUED';f.state.job.status='QUEUED';
  assert.equal((await inspectMax2PreTeacherAdmission(f.args)).allowed,false);
  assert.equal((await inspectMax2PreTeacherAdmission({...f.args,purpose:'claim'})).allowed,true);
  f.args.job.status='WAITING_TEACHER';f.args.job.result_json={teacher_bridge:{status:'WAITING_TEACHER',request:{request_id:'old'}}};
  f.state.job=structuredClone(f.args.job);
  assert.equal((await inspectMax2PreTeacherAdmission({...f.args,purpose:'mirror'})).allowed,false);
});
test('public direct production Teacher entry rejects even an existing preflight or pending review',async()=>{
  const {prepareAutonomyTeacherRequest}=await import('../../src/evolution/autonomy-runtime-core.js');
  const f=fixture();
  for(const bridge of [null,{status:'WAITING_TEACHER'},{status:'ANSWERED'}]){
    const job={...f.args.job,plan_json:{preflight:{execution_policy:'LOCAL_ONLY'}},result_json:{teacher_bridge:bridge}};
    await assert.rejects(prepareAutonomyTeacherRequest({env:f.args.env,job,repository:{
      get:async()=>job,update:()=>{throw Error('UNEXPECTED_WRITE');}
    }}),{code:'MAX2_LOCAL_PRETEACHER_REQUIRED'});
  }
});

test('only a persisted local degraded Teacher request can be mirrored; queuing is useful progress',async()=>{
  const {autonomyTickAdvanced}=await import('../../src/evolution/autonomy-runtime-core.js');
  const f=fixture(),j=f.args.job;
  j.status='WAITING_TEACHER';
  j.plan_json={max2_execution_policy:'LOCAL_ONLY',preflight:{
    execution_policy:'LOCAL_ONLY',provider_invocation_attempted:false,cloud_fallback_allowed:false,
    council:{degraded:true,development_allowed:false}}};
  j.result_json={teacher_bridge:{status:'WAITING_TEACHER',request:{
    type:'MEL_TEACHER_REVIEW_REQUEST',request_id:'review-1',target_sha:sha,candidate:{sha},
    provenance:{job_id:j.id},spec:{execution_policy:'LOCAL_ONLY',code_generation_allowed:false},
    council:{status:'DEGRADED',development_allowed:false}
  },evidence:{execution_policy:'LOCAL_ONLY',candidate_sha:sha}}};
  f.state.job=structuredClone(j);
  assert.equal((await inspectMax2PreTeacherAdmission({...f.args,purpose:'mirror'})).allowed,true);
  f.state.job.result_json.teacher_bridge.request.target_sha='c'.repeat(40);
  assert.equal((await inspectMax2PreTeacherAdmission({...f.args,purpose:'mirror'})).allowed,false);
  assert.equal(autonomyTickAdvanced(['MAX2_TEACHER_REQUEST_QUEUED']),true);
  assert.equal(autonomyTickAdvanced(['MAX2_WAITING_TEACHER']),false);
});
