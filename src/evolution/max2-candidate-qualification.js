// Optional second scope of the signed owner workflow, for exactly one
// local candidate package. It never applies a patch or grants a release.
import {readMax2OneClickPolicy} from './max2-one-click-policy.js';

export const QUALIFICATION_MODE='OWNER_SIGNED_CANDIDATE';
export const QUALIFICATION_CONFIRM='PREPARE_LOCAL_MAX2_CANDIDATE';
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);
const digest=async data=>Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256',
 new TextEncoder().encode(JSON.stringify(data)))),b=>b.toString(16).padStart(2,'0')).join('');

export function candidateMode(env){
 return env?.MEL_MAX2_LOCAL_PUBLICATION_ENABLED===QUALIFICATION_MODE&&
  env.MEL_AUTONOMY_ENGINE==='MAX2_ONLY'&&env.MEL_MAX2_RUNTIME_ENABLED==='true'&&
  env.MEL_MAX2_LOCAL_RUNTIME_ENABLED==='true'&&env.MEL_MAX2_LOCAL_TEACHER_ENABLED==='true'&&
  env.MEL_RUNTIME_ENV!=='preview'&&env.MEL_PREVIEW_ISOLATED!=='true';
}

// Only the authenticated post-release launch can persist this pair of
// labels with a fresh intent. A body, a chat turn and a feature switch are
// never a substitute. Check again after the plan is bound to one job.
export function candidateLaunch(env,control){
 if(!candidateMode(env)||!control||control.paused!==false||
    control.max_autonomy!==true||control.owner_stopped===true||control.repair||control.repair_invalid||
    control.max2_release_reauthorization_required||typeof control.reason!=='string')return null;
 const ongoing=control.max2_continuity;
 const deliveryRun=ongoing?.deliveryRun;
 if(deliveryRun!==undefined){
  if(ongoing.schema!=='mel.max2.continuity/v1'||!Number.isSafeInteger(deliveryRun)||deliveryRun<1||
     ongoing.ownerVersion!==control.owner_control_version||!Number.isSafeInteger(ongoing.decisionAt)||
     ongoing.decisionAt<=0||ongoing.decisionAt>ongoing.ownerVersion||!ongoing.policy||
     !same(ongoing.policy,readMax2OneClickPolicy(env))||control.max2_candidate_authorization)return null;
 }else if(control.source!=='owner-release-command')return null;
 const [,id]=/^owner-candidate-package-([1-9][0-9]{0,15})$/.exec(control.reason)||[];
 const worker=env.MEL_DEPLOYED_GIT_SHA||(typeof MEL_DEPLOYED_GIT_SHA!=='undefined'?MEL_DEPLOYED_GIT_SHA:'');
 if((!deliveryRun&&!Number.isSafeInteger(Number(id)))||!Number.isSafeInteger(control.owner_control_version)||
    control.owner_control_version<=0||!/^[a-f0-9]{40}$/.test(worker)||control.launch_approved_sha!==worker||
    !/^[a-f0-9]{64}$/.test(control.launch_gate_digest||''))return null;
 if(deliveryRun)return {schema:'mel.max2.owner-delivery/v1',deliveryRun,decisionAt:ongoing.decisionAt,workerSha:worker,
  ownerControlVersion:control.owner_control_version,launchGateDigest:control.launch_gate_digest};
 const scope={schema:'mel.max2.owner-candidate-package/v1',run:Number(id),workerSha:worker,
  ownerControlVersion:control.owner_control_version,launchGateDigest:control.launch_gate_digest};
 return same(control.max2_candidate_authorization,scope)?scope:null;
}

export async function authorizedPackage(env,selection,job,now=Date.now()){
 const g=selection?.grant;
 if(selection?.allowed!==true||g?.localPublication!==true||g.executionPolicy!=='LOCAL_ONLY')return false;
 // Existing explicitly enabled manual pilot installations keep their own policy.
 if(env?.MEL_MAX2_LOCAL_PUBLICATION_ENABLED==='true')return true;
 if(g.approvedAt>now||now>=g.expiresAt)return false;
 try{
  return await signedPackageReviewMatches(env,JSON.parse(selection.controlRow.metadata_json),g,job);
 }catch{return false;}
}

// Verify the original signed scope independently of its runtime clock.
// This alone is not permission to execute a command or publish a change.
export async function signedPackageReviewMatches(env,control,g,job){
 try{
  if(g?.localPublication!==true||g.executionPolicy!=='LOCAL_ONLY')return false;
  const scope=candidateLaunch(env,control);
  const r=control.max2_one_click_review,p=readMax2OneClickPolicy(env),b=job.result_json.teacher_bridge;
  if(!scope||!p||control.max2_one_click_intent!=null||g.repairRevisionDigest!==undefined||
     g.expiresAt-g.approvedAt!==p.ttlMinutes*60000||
     r?.schema!=='mel.max2.one-click-review/v1'||!same(r.candidateScope,scope)||!same(r.policy,p)||
     r.workerSha!==scope.workerSha||r.ownerControlVersion!==scope.ownerControlVersion||
     r.launchGateDigest!==scope.launchGateDigest||r.jobId!==job.id||r.teacherRequestId!==b.request.request_id||
     r.candidateSha!==scope.workerSha||g.candidateSha!==r.candidateSha||g.workerSha!==r.workerSha||
     g.ownerControlVersion!==r.ownerControlVersion||g.launchGateDigest!==r.launchGateDigest||
     g.teacherRequestId!==r.teacherRequestId||g.jobId!==r.jobId||
     !same(g.modelSpecs,p.modelSpecs)||!same(g.implementationSpec,p.implementationSpec)||
     b.status!=='ANSWERED'||b.review?.verdict!=='APPROVE_PLAN'||b.review.development_allowed!==true||
     b.review.provenance?.teacher!=='MAX2_LOCAL_OLLAMA'||b.request.target_sha!==g.candidateSha||
     b.request.candidate?.sha!==g.candidateSha||b.request.candidate?.branch!=='candidate/mel-clean-autonomy')return false;
  if(!same(control.max2_cutover,g)||r.jobRevision>job.updated_at||
     !Number.isSafeInteger(r.jobRevision)||r.jobRevision<=0)return false;
  return r.teacherReviewDigest===await digest({request:b.request,review:b.review,evidence:b.evidence})&&
    await digest(r)===g.safetyReviewDigest;
 }catch{return false;}
}

// Qualify only the exact signed local package for the existing test bridge.
// The queue, the OIDC claim and the precommit read must independently agree.
// This check never authorizes deploying a Worker or promoting an untested ref.
export async function qualifyDeliveryBridge(env,auth,job,now=Date.now()){
 try{
  if(!env?.DB||!candidateMode(env)||!['TEACHER_APPROVED','CLAIMED'].includes(job.status)||
     !Array.isArray(job.files_json)||!job.files_json.length||!job.tests_json?.some(t=>t.command==='test')||
     job.result_json?.candidate_ci_failure||job.result_json?.dev_bridge?.needs_repair||
     !await authorizedPackage(env,auth,job,now))return false;
  const control=JSON.parse(auth.controlRow.metadata_json),scope=candidateLaunch(env,control);
  if(!scope?.deliveryRun||scope.schema!=='mel.max2.owner-delivery/v1')return false;
  const policy=readMax2OneClickPolicy(env);
  const {verifyMax2LocalTeacherApprovalReceipt}=await import('./max2-local-teacher-review.js');
  const {readMax2LocalReadiness}=await import('./max2-local-only-policy.js');
  const {SINGLE_FLIGHT_AUTONOMY_JOB_SQL}=await import('./provider-exhaustion-rotation.js');
  // The job can be CLAIMED between acceptance and precommit. Verify the
  // original Teacher input and receipt without changing the persistent job.
  if(!await verifyMax2LocalTeacherApprovalReceipt({env,job:{...job,status:'TEACHER_APPROVED'},
      intent:scope,policy}))return false;
  const live=await readMax2LocalReadiness(env,{requirePinnedModel:true});
  if(!live.ok||live.device_id!==auth.grant.implementationSpec.deviceId)return false;
  const holder=await env.DB.prepare(SINGLE_FLIGHT_AUTONOMY_JOB_SQL).first();
  if(holder?.id!==job.id)return false;
  const fresh=await env.DB.prepare('SELECT status,metadata_json FROM dev_bridge_state WHERE bridge_id=?')
   .bind('mel-autonomy-control').first();
  return fresh?.status===auth.controlRow.status&&fresh.metadata_json===auth.controlRow.metadata_json&&Date.now()<auth.grant.expiresAt;
 }catch{return false;}
}
