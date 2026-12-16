// Fail-closed MAX2 runtime preflight. This module never invokes a provider,
// reserves neurons, acquires a lease, changes a mission or authorizes release.
const wait=code=>({kind:'WAIT',code,labOnly:true,preflightEligible:false,providerInvocationAllowed:false,activationAuthorized:false,productionReadiness:false});
const SHA=/^[a-f0-9]{40}$/i;
const DIGEST=/^[a-f0-9]{64}$/;
// Only cloud-specific blockers are inapplicable to a strictly local lane.
// Never disregard unknown blockers, owner, lease, maintenance, checkpoint,
// SHA divergence or unresolved tracked calls.
const CLOUD_ONLY_BLOCKERS=new Set([
 'INDEPENDENT_OLD_WORKER_DRAIN_PROOF_REQUIRED','SHARED_RUNTIME_NOT_ACTIVATED',
 'TRACKED_DRAIN_NOT_COMPLETE','NEURON_BUDGET_NOT_OBSERVED',
 'EFFECTIVE_BACKGROUND_CAP_UNVERIFIED','BACKGROUND_NEURON_SHARE_EXHAUSTED'
]);
export function max2RuntimeBlockersForPolicy(blockers,{localOnly=false}={}){
 if(!Array.isArray(blockers))return null;
 return blockers.filter(code=>!localOnly||!CLOUD_ONLY_BLOCKERS.has(code));
}
export function evaluateMax2RuntimeAdmissionPreflight(evidence,{localOnly=false}={}){
 if(!evidence||typeof evidence!=='object'||Array.isArray(evidence))return wait('MAX2_PREFLIGHT_EVIDENCE_MISSING');
 if(evidence.ok!==true||evidence.schema!=='mel.max2.cutover-readonly.v1'
  ||evidence.proof_source!=='live-cloudflare-and-d1-readonly'||evidence.rows_written!==0
  ||evidence.activation_authorized!==false||!SHA.test(String(evidence.deployed_sha||''))
  ||typeof evidence.cloudflare_version_id!=='string'||!evidence.cloudflare_version_id)return wait('MAX2_PREFLIGHT_PROVENANCE_UNVERIFIED');
 const owner=evidence.owner_control;
 if(!owner||owner.paused!==false||owner.max_autonomy!==true||owner.pause_class!=='RUNNING'
  ||!Number.isSafeInteger(owner.control_version)||owner.control_version<=0
  ||!Number.isSafeInteger(owner.owner_control_version)||owner.owner_control_version<=0
  ||owner.launch_approved_sha!==evidence.deployed_sha)return wait('MAX2_PREFLIGHT_OWNER_CONTROL_BLOCKED');
 const runtime=evidence.runtime_state;
 if(!runtime||runtime.lease?.state!=='ACTIVE')return wait('MAX2_PREFLIGHT_RUNTIME_LEASE_BLOCKED');
 if(runtime.maintenance?.state!=='CLEAR')return wait('MAX2_PREFLIGHT_MAINTENANCE_BLOCKED');
 if(runtime.checkpoint?.state==='STARTED')return wait('MAX2_PREFLIGHT_CHECKPOINT_RECONCILIATION_REQUIRED');
 if(!['ABSENT','DONE'].includes(runtime.checkpoint?.state))return wait('MAX2_PREFLIGHT_CHECKPOINT_UNVERIFIED');
 const budget=runtime.budget;
 if(!localOnly&&(budget?.state!=='OBSERVED'||budget.runtime_cap_verified!==true
  ||budget.cap_context!=='BACKGROUND'
  ||!['WORKER_VERSION_PLAIN_TEXT','WORKER_VERSION_DEFAULT'].includes(budget.cap_source)
  ||budget.worker_version_id!==evidence.cloudflare_version_id
  ||typeof budget.effective_daily_cap!=='number'||!Number.isFinite(budget.effective_daily_cap)||budget.effective_daily_cap<=0
  ||typeof budget.background_share!=='number'||budget.background_share<=0||budget.background_share>1
  ||!Number.isSafeInteger(budget.effective_cap)||budget.effective_cap!==Math.floor(budget.effective_daily_cap*budget.background_share)
  ||typeof budget.neurons!=='number'||!Number.isFinite(budget.neurons)||budget.neurons<0))
  return wait('MAX2_PREFLIGHT_EFFECTIVE_BACKGROUND_CAP_UNVERIFIED');
 if(!localOnly&&budget.neurons>=budget.effective_cap)return wait('MAX2_PREFLIGHT_BACKGROUND_BUDGET_EXHAUSTED');
 const mission=evidence.active_mission;
 if(!mission||typeof mission.id!=='string'||!mission.id.trim()||!['TEACHER_APPROVED','READY_FOR_REVIEW'].includes(mission.status)
  ||mission.candidate_branch_is_canonical!==true
  ||!Number.isSafeInteger(mission.updated_at)||mission.updated_at<=0
  ||!DIGEST.test(String(mission.handoff_payload_digest||'')))return wait('MAX2_PREFLIGHT_CANONICAL_MISSION_BLOCKED');
 const handoff=mission.handoff_contract;
 if(handoff?.state!=='SHAPE_VALIDATED'||handoff.lab_only!==true||handoff.production_readiness!==false
  ||handoff.candidate_branch!=='candidate/mel-clean-autonomy'||!SHA.test(String(handoff.candidate_sha||''))
  ||!Number.isSafeInteger(handoff.file_count)||handoff.file_count<1
  ||!Number.isSafeInteger(handoff.test_count)||handoff.test_count<1)return wait('MAX2_PREFLIGHT_HANDOFF_BLOCKED');
 const applicableBlockers=max2RuntimeBlockersForPolicy(evidence.blockers,{localOnly});
 if(!applicableBlockers)return wait('MAX2_PREFLIGHT_BLOCKER_PROOF_MISSING');
 if(applicableBlockers.length)return wait('MAX2_PREFLIGHT_EXISTING_BLOCKERS');
 return {kind:'MAX2_ADMISSION_PREFLIGHT_VALIDATED',labOnly:true,preflightEligible:true,
  providerInvocationAllowed:false,activationAuthorized:false,productionReadiness:false,
  jobId:mission.id,deployedSha:evidence.deployed_sha,candidateBranch:handoff.candidate_branch,
  candidateSha:handoff.candidate_sha,checkpointState:runtime.checkpoint.state,
  budgetDay:localOnly?null:budget.day??null,controlVersion:owner.control_version};
}
