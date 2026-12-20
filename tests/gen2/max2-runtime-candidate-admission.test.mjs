import test from 'node:test';
import assert from 'node:assert/strict';
import { evaluateMax2RuntimeCandidateAdmission, evaluateMax2LocalCandidateAdmission } from '../../src/evolution/max2-runtime-candidate-admission.js';

const sha = 'a'.repeat(40);
const digest = 'b'.repeat(64);
const evidence = () => ({
  ok: true, schema: 'mel.max2.cutover-readonly.v1',
  proof_source: 'live-cloudflare-and-d1-readonly', rows_written: 0,
  activation_authorized: false, deployed_sha: sha, cloudflare_version_id: 'v1',
  owner_control: { paused: false, max_autonomy: true, pause_class: 'RUNNING',
    control_version: 2, owner_control_version: 3, launch_approved_sha: sha },
  runtime_state: { lease: { state: 'ACTIVE' }, maintenance: { state: 'CLEAR' },
    checkpoint: { state: 'DONE' }, budget: { state: 'OBSERVED', runtime_cap_verified: true,
      cap_context: 'BACKGROUND', cap_source: 'WORKER_VERSION_DEFAULT',
      worker_version_id: 'v1', effective_daily_cap: 9000, background_share: .6,
      effective_cap: 5400, neurons: 200, day: '2026-12-05' } },
  active_mission: { id: 'mission-1', status: 'TEACHER_APPROVED',
    candidate_branch_is_canonical: true, updated_at: 1,
    handoff_payload_digest: digest, handoff_contract: { state: 'SHAPE_VALIDATED',
      lab_only: true, production_readiness: false,
      candidate_branch: 'candidate/mel-clean-autonomy', candidate_sha: sha,
      file_count: 1, test_count: 1 } }, blockers: []
});
const DB = { prepare() {} };
const metered = { __melNeuronBudget: true, __melTrackedCutover: true, run: async () => ({}) };

test('candidate admission validates evidence and the existing shared meter without dispatch', () => {
  const result = evaluateMax2RuntimeCandidateAdmission({ DB, AI: metered }, evidence());
  assert.equal(result.kind, 'MAX2_CANDIDATE_ADMISSION_VALIDATED');
  assert.equal(result.jobId, 'mission-1');
  assert.equal(result.providerInvocationAllowed, false);
  assert.equal(result.activationAuthorized, false);
  assert.equal(result.productionReadiness, false);
});

test('rejects raw cloud even with eligible evidence', () => {
  const result = evaluateMax2RuntimeCandidateAdmission({ DB, AI: { run() {} } }, evidence());
  assert.equal(result.kind, 'WAIT');
  assert.equal(result.code, 'MAX2_RUNTIME_CLOUD_METER_UNVERIFIED');
});

test('rejects owner stop even with metered cloud', () => {
  const stopped = evidence();
  stopped.owner_control.paused = true;
  const result = evaluateMax2RuntimeCandidateAdmission({ DB, AI: metered }, stopped);
  assert.equal(result.kind, 'WAIT');
  assert.equal(result.code, 'MAX2_PREFLIGHT_OWNER_CONTROL_BLOCKED');
});

test('rejects missing blocker proof instead of assuming no blockers', () => {
  const unknown = evidence();
  delete unknown.blockers;
  const result = evaluateMax2RuntimeCandidateAdmission({ DB, AI: metered }, unknown);
  assert.equal(result.kind, 'WAIT');
  assert.equal(result.code, 'MAX2_PREFLIGHT_BLOCKER_PROOF_MISSING');
  assert.equal(result.providerInvocationAllowed, false);
});

test('legacy synchronous preflight cannot silently use the cloud for a selected PC mode', () => {
  const local = { __melLocalPc: true, run: async () => ({}) };
  const result = evaluateMax2RuntimeCandidateAdmission({ DB, AI: local, MEL_CLOUD_AI: metered }, evidence());
  assert.equal(result.kind, 'WAIT');
  assert.equal(result.code, 'MAX2_LOCAL_READINESS_REQUIRED');
});
function localEnv({enabled=true,stale=false,strict=true,pinned=true,cpuGuard=true,cpuContract='v1',engineVersion='1.5.45',profile='light',cpu=10,ram=8192,activeJobs=0,queueState,queueAge=0}={}) {
  // Snapshot the fixture before the readiness check captures its clock.
  // Repeated Date.now() calls inside asynchronous DB mocks can otherwise
  // fabricate a heartbeat in the future relative to the selection time.
  const observed=Date.now()-100;
  const row=()=>({id:'pc',platform:'windows',halted:0,last_seen_at:observed,
    metadata:JSON.stringify({remote_access_enabled:true,local_compute_enabled:enabled,
      local_compute_profile:profile,local_only_ollama_contract:strict?'v1':null,local_only_model_digest_contract:pinned?'v1':null,engine_version:engineVersion,max2_observed_cpu_guard_contract:cpuGuard?cpuContract:null,engine_heartbeat_at:observed,
      ...(queueState===undefined?{}:{command_queue_diag:{state:queueState,received_at:observed-queueAge}}),
      local_compute_telemetry:{observed_at:observed-(stale?20000:0),cpu_percent:cpu,free_ram_mb:ram,
        on_battery:false,user_busy:false,gpu_available:false,active_jobs:activeJobs}})});
  const db={prepare(sql){
    assert.doesNotMatch(sql,/mel_ai_neuron|INSERT|UPDATE|CREATE/);
    return {all:async()=>({results:[row()]}),bind:()=>({first:async()=>row()})};
  }};
  return {DB:db,MEL_INFERENCE:'local-pc'};
}
test('PC preflight ignores only cloud quota and cutover prerequisites, with no cloud binding', async () => {
  const x=evidence(); x.runtime_state.budget=undefined;
  x.blockers=['SHARED_RUNTIME_NOT_ACTIVATED','BACKGROUND_NEURON_SHARE_EXHAUSTED'];
  const result=await evaluateMax2LocalCandidateAdmission(localEnv(),x);
  assert.equal(result.kind,'MAX2_LOCAL_CANDIDATE_ADMISSION_VALIDATED');
  assert.equal(result.executionPolicy,'LOCAL_ONLY'); assert.equal(result.profile,'light');
  assert.equal(result.providerInvocationAllowed,false);assert.equal(result.activationAuthorized,false);
});
test('local preflight preserves owner, receipt and unknown blocker gates',async()=>{
  for(const blocker of ['UNRESOLVED_TRACKED_CALLS','CUTOVER_WORKER_SHA_MISMATCH','UNKNOWN']){
    const x=evidence();x.blockers=[blocker];
    assert.equal((await evaluateMax2LocalCandidateAdmission(localEnv(),x)).code,'MAX2_PREFLIGHT_EXISTING_BLOCKERS');
  }
  const x=evidence();x.owner_control.pause_class='SAFETY_STOP';
  assert.equal((await evaluateMax2LocalCandidateAdmission(localEnv(),x)).code,'MAX2_PREFLIGHT_OWNER_CONTROL_BLOCKED');
  assert.equal((await evaluateMax2LocalCandidateAdmission(localEnv({enabled:false}),evidence())).code,'LOCAL_COMPUTE_DISABLED');
  assert.equal((await evaluateMax2LocalCandidateAdmission(localEnv({stale:true}),evidence())).code,'COMPUTE_TELEMETRY_STALE');
});
test('rejects a divergent cloud binding even if the primary AI binding is metered', () => {
  const result = evaluateMax2RuntimeCandidateAdmission({
    DB, AI: metered, MEL_CLOUD_AI: { __melNeuronBudget: true, __melTrackedCutover: true, run: async () => ({}) },
  }, evidence());
  assert.equal(result.kind, 'WAIT');
  assert.equal(result.code, 'MAX2_RUNTIME_CLOUD_BINDING_DIVERGED');
  assert.equal(result.productionReadiness, false);
});

test('old Companion cannot be admitted to strict PC inference even when green',async()=>{
 assert.equal((await evaluateMax2LocalCandidateAdmission(localEnv({strict:false}),evidence())).code,'LOCAL_AI_STRICT_ENGINE_REQUIRED');
 const missingPin=await evaluateMax2LocalCandidateAdmission(localEnv({pinned:false}),evidence());
 assert.equal(missingPin.kind,'WAIT');
 assert.equal(missingPin.code,'LOCAL_AI_MODEL_DIGEST_ENGINE_REQUIRED');
 assert.equal(missingPin.providerInvocationAllowed,false);
 for(const opts of [{engineVersion:'1.5.44'},{cpuGuard:false},{engineVersion:'1.5.45-beta'}]){
  const missingGuard=await evaluateMax2LocalCandidateAdmission(localEnv(opts),evidence());
  assert.equal(missingGuard.kind,'WAIT');assert.equal(missingGuard.code,'LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED');assert.equal(missingGuard.providerInvocationAllowed,false);
 }
});


test('MAX2 admission requires the saved light profile and CPU strictly below 15 percent',async()=>{
 for(const opts of [{cpu:15},{cpu:25},{profile:'balanced'},{profile:'balanced',ram:2048},{profile:'performance'}]){
  const result=await evaluateMax2LocalCandidateAdmission(localEnv(opts),evidence());
  assert.equal(result.kind,'WAIT');assert.equal(result.code,'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE');assert.equal(result.providerInvocationAllowed,false);
 }
 assert.equal((await evaluateMax2LocalCandidateAdmission(localEnv({cpu:14.9}),evidence())).kind,'MAX2_LOCAL_CANDIDATE_ADMISSION_VALIDATED');
 assert.equal((await evaluateMax2LocalCandidateAdmission(localEnv({activeJobs:1}),evidence())).code,'COMPUTE_BUSY');
});

test('fresh unresolved native journal vetoes new MAX2 admission even with low CPU',async()=>{
 for(const queueState of ['receipt_pending','execution_intent_pending','local_slot_quarantined',
  'journal_read_failed','journal_delivery_failed','journal_cleanup_failed','execution_cycle_unavailable']){
  const result=await evaluateMax2LocalCandidateAdmission(localEnv({queueState,cpu:5}),evidence());
  assert.equal(result.kind,'WAIT');
  assert.equal(result.code,'MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED');
  assert.equal(result.providerInvocationAllowed,false);
 }
 for(const opts of [{queueState:'idle'},{queueState:'completed'},{queueState:'historical_quarantine'},{queueState:'receipt_pending',queueAge:21000},
  {queueState:'receipt_pending',queueAge:-100000},{queueState:'PRIVATE_UNRECOGNIZED'}])
  assert.equal((await evaluateMax2LocalCandidateAdmission(localEnv(opts),evidence())).kind,'MAX2_LOCAL_CANDIDATE_ADMISSION_VALIDATED');
});


test('v2 uses Companion PC priority instead of a separate MAX2 total CPU threshold',async()=>{
 for(const cpu of [15,25,69.9]){
  const r=await evaluateMax2LocalCandidateAdmission(localEnv({cpu,engineVersion:'1.5.46',cpuContract:'v2'}),evidence());
  assert.equal(r.kind,'MAX2_LOCAL_CANDIDATE_ADMISSION_VALIDATED');assert.equal(r.providerInvocationAllowed,false);
 }
 for(const [opts,code] of [[{cpu:70},'PC_CPU_BUSY'],[{ram:1024},'INSUFFICIENT_FREE_RAM'],[{profile:'balanced'},'LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE'],[{activeJobs:1},'COMPUTE_BUSY']]){
  const r=await evaluateMax2LocalCandidateAdmission(localEnv({engineVersion:'1.5.46',cpuContract:'v2',...opts}),evidence());
  assert.equal(r.kind,'WAIT');assert.equal(r.code,code);
 }
 assert.equal((await evaluateMax2LocalCandidateAdmission(localEnv({engineVersion:'1.5.45',cpuContract:'v2'}),evidence())).code,'LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED');
});

test('v3 uses the exact selected profile and CPU recovery headroom, without provider calls',async()=>{
 const {readMax2LocalReleasePreflight,readMax2LocalReadiness}=await import('../../src/evolution/max2-local-only-policy.js');
 for(const [profile,target,ram] of [['light',15,2048],['balanced',35,4096],['performance',60,7168]]){
  const env=(overrides={})=>localEnv({cpuContract:'v3',engineVersion:'1.5.50',profile,cpu:79.9,ram,...overrides});
  const ready=await readMax2LocalReleasePreflight(env());
  assert.equal(ready.local_readiness,'READY',JSON.stringify(ready));
  assert.equal(ready.profile,profile);
  assert.equal(ready.cpu_target_percent,target);
  assert.equal(ready.provider_invocation_attempted,false);
  const busy=await readMax2LocalReleasePreflight(env({cpu:80}));
  assert.equal(busy.reason,'PC_CPU_BUSY');
  assert.deepEqual(busy.reason_detail,{cpu_percent:80,threshold_percent:80});
  const low=await readMax2LocalReleasePreflight(env({ram:ram-1}));
  assert.equal(low.reason,'INSUFFICIENT_FREE_RAM');
  assert.equal(low.reason_detail.required_ram_mb,ram);
  for(const overrides of [{engineVersion:'1.5.49'},{cpuContract:'v2'},{activeJobs:1},{stale:true},{enabled:false},{pinned:false},{queueState:'receipt_pending'}])
   assert.equal((await readMax2LocalReleasePreflight(env(overrides))).local_readiness,'WAIT',JSON.stringify(overrides));
  const options={requirePinnedModel:true,cpuRecoveryAfter:Date.now()-200};
  assert.equal((await readMax2LocalReadiness(env({cpu:80-target}),options)).code,'MAX2_LOCAL_TEACHER_CPU_COOLDOWN');
  assert.equal((await readMax2LocalReadiness(env({cpu:79-target}),options)).ok,true);
 }
});
