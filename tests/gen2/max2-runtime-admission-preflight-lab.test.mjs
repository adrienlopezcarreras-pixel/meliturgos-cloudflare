import test from 'node:test';
import assert from 'node:assert/strict';
import {evaluateMax2RuntimeAdmissionPreflight} from '../../src/evolution/max2-runtime-admission-preflight-lab.js';

const deployed='a'.repeat(40),candidate='b'.repeat(40);
function evidence(){
 return {
  ok:true,schema:'mel.max2.cutover-readonly.v1',proof_source:'live-cloudflare-and-d1-readonly',
  deployed_sha:deployed,cloudflare_version_id:'version-01',rows_written:0,activation_authorized:false,blockers:[],
  owner_control:{paused:false,max_autonomy:true,pause_class:'RUNNING',control_version:12,owner_control_version:12,launch_approved_sha:deployed},
  runtime_state:{lease:{state:'ACTIVE'},maintenance:{state:'CLEAR'},checkpoint:{state:'DONE'},
   budget:{state:'OBSERVED',day:'2026-12-05',neurons:1200,effective_daily_cap:9000,effective_cap:5400,background_share:0.6,runtime_cap_verified:true,cap_context:'BACKGROUND',cap_source:'WORKER_VERSION_DEFAULT',worker_version_id:'version-01'}},
  active_mission:{id:'job-01',status:'TEACHER_APPROVED',updated_at:120,candidate_branch_is_canonical:true,
   handoff_payload_digest:'c'.repeat(64),handoff_contract:{state:'SHAPE_VALIDATED',lab_only:true,production_readiness:false,
    candidate_branch:'candidate/mel-clean-autonomy',candidate_sha:candidate,file_count:2,test_count:3}}
 };
}

test('validates preflight shape but explicitly never invokes provider or authorizes activation',()=>{
 const r=evaluateMax2RuntimeAdmissionPreflight(evidence());
 assert.deepEqual(r,{kind:'MAX2_ADMISSION_PREFLIGHT_VALIDATED',labOnly:true,preflightEligible:true,
  providerInvocationAllowed:false,activationAuthorized:false,productionReadiness:false,
  jobId:'job-01',deployedSha:deployed,candidateBranch:'candidate/mel-clean-autonomy',
  candidateSha:candidate,checkpointState:'DONE',budgetDay:'2026-12-05',controlVersion:12});
});
test('fails closed on absent or unverified production provenance',()=>{
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(null).code,'MAX2_PREFLIGHT_EVIDENCE_MISSING');
 const x=evidence();x.rows_written=1;
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(x).code,'MAX2_PREFLIGHT_PROVENANCE_UNVERIFIED');
 const y=evidence();y.cloudflare_version_id='';
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(y).code,'MAX2_PREFLIGHT_PROVENANCE_UNVERIFIED');
});
test('fails closed for SAFETY_STOP, paused, disabled autonomy, or wrong owner SHA',()=>{
 for(const patch of [
  {pause_class:'SAFETY_STOP'},
  {paused:true},
  {max_autonomy:false},
  {launch_approved_sha:candidate}
 ]){
  const x=evidence();Object.assign(x.owner_control,patch);
  const r=evaluateMax2RuntimeAdmissionPreflight(x);
  assert.equal(r.code,'MAX2_PREFLIGHT_OWNER_CONTROL_BLOCKED');
  assert.equal(r.providerInvocationAllowed,false);
  assert.equal(r.activationAuthorized,false);
 }
});
test('fails closed on absent, expired, or unknown runtime lease and maintenance fence',()=>{
 for(const lease of [{state:'ABSENT'},{state:'EXPIRED'},{state:'UNKNOWN'}]){
  const x=evidence();x.runtime_state.lease=lease;
  assert.equal(evaluateMax2RuntimeAdmissionPreflight(x).code,'MAX2_PREFLIGHT_RUNTIME_LEASE_BLOCKED');
 }
 const y=evidence();y.runtime_state.maintenance={state:'EXPIRED_REQUIRES_RECOVERY'};
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(y).code,'MAX2_PREFLIGHT_MAINTENANCE_BLOCKED');
});
test('requires checkpoint reconciliation and measured shared budget headroom',()=>{
 const x=evidence();x.runtime_state.checkpoint={state:'STARTED'};
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(x).code,'MAX2_PREFLIGHT_CHECKPOINT_RECONCILIATION_REQUIRED');
 const y=evidence();y.runtime_state.checkpoint={state:'INVALID'};
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(y).code,'MAX2_PREFLIGHT_CHECKPOINT_UNVERIFIED');
 const z=evidence();z.runtime_state.budget={state:'NO_TODAY_ROW'};
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(z).code,'MAX2_PREFLIGHT_EFFECTIVE_BACKGROUND_CAP_UNVERIFIED');
 const unknownCap=evidence();unknownCap.runtime_state.budget.runtime_cap_verified=false;
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(unknownCap).code,'MAX2_PREFLIGHT_EFFECTIVE_BACKGROUND_CAP_UNVERIFIED');
 const wrongContext=evidence();wrongContext.runtime_state.budget.cap_context='INTERACTIVE';
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(wrongContext).code,'MAX2_PREFLIGHT_EFFECTIVE_BACKGROUND_CAP_UNVERIFIED');
 const q=evidence();q.runtime_state.budget.neurons=5400;
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(q).code,'MAX2_PREFLIGHT_BACKGROUND_BUDGET_EXHAUSTED');
});
test('requires canonical dispatchable mission and a structurally validated handoff',()=>{
 const x=evidence();x.active_mission.status='QUEUED';
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(x).code,'MAX2_PREFLIGHT_CANONICAL_MISSION_BLOCKED');
 const y=evidence();y.active_mission.handoff_contract.state='NOT_READY';
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(y).code,'MAX2_PREFLIGHT_HANDOFF_BLOCKED');
 const z=evidence();z.blockers=['OWNER_CONTROL_NOT_RUNNING'];
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(z).code,'MAX2_PREFLIGHT_EXISTING_BLOCKERS');
});

test('requires a concrete mission identity and explicit blocker proof',()=>{
 for(const id of [null,'','   ']){
  const x=evidence();x.active_mission.id=id;
  assert.equal(evaluateMax2RuntimeAdmissionPreflight(x).code,'MAX2_PREFLIGHT_CANONICAL_MISSION_BLOCKED');
 }
 const missing=evidence();delete missing.blockers;
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(missing).code,'MAX2_PREFLIGHT_BLOCKER_PROOF_MISSING');
 const invalid=evidence();invalid.blockers=null;
 assert.equal(evaluateMax2RuntimeAdmissionPreflight(invalid).code,'MAX2_PREFLIGHT_BLOCKER_PROOF_MISSING');
});

test('requires explicit blocker list and a real mission ID',()=>{
 for(const value of [undefined,null,{},'']){
  const x=evidence();x.blockers=value;
  assert.equal(evaluateMax2RuntimeAdmissionPreflight(x).code,'MAX2_PREFLIGHT_BLOCKER_PROOF_MISSING');
 }
 for(const value of [undefined,null,0,'','   ']){
  const x=evidence();x.active_mission.id=value;
  assert.equal(evaluateMax2RuntimeAdmissionPreflight(x).code,'MAX2_PREFLIGHT_CANONICAL_MISSION_BLOCKED');
 }
});
