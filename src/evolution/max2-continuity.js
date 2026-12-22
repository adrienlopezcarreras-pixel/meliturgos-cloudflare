// Reconcile the existing owner choice. No model, command or job is run here.
import {continuousLocalPolicy,readAutonomyControl,setAutonomyControl,autonomyControlCasValues} from './autonomy-control.js';
import {readMax2OneClickPolicy,makeMax2OneClickIntent} from './max2-one-click-policy.js';
import {AUTONOMY_RUNTIME_LEASE_KEY} from './autonomy-runtime-lease.js';
import {MAINTENANCE_FENCE_ID} from '../maintenance/maintenance-gate.js';

export function localPolicy(env,control){
  if(env?.MEL_AUTONOMY_ENGINE!=='MAX2_ONLY'||env.MEL_MAX2_LOCAL_TEACHER_ENABLED!=='true')return null;
  const stored=continuousLocalPolicy(control);
  return stored && JSON.stringify(stored)===JSON.stringify(readMax2OneClickPolicy(env)) ? stored : null;
}

export function continuousDeliveryPolicy(env,control){
  const policy=localPolicy(env,control),decision=control?.max2_continuity;
  if(!policy||decision?.schema!=='mel.max2.continuity/v1'||
     !Number.isSafeInteger(decision.deliveryRun)||decision.deliveryRun<1||
     !Number.isSafeInteger(decision.decisionAt)||decision.decisionAt<=0||
     decision.ownerVersion!==control.owner_control_version||decision.decisionAt>decision.ownerVersion||
     control.max2_candidate_authorization)return null;
  return policy;
}

export async function resumeLocalSchedule({env,control,sha,repository,prepare}){
  if(!localPolicy(env,control)||!/^[a-f0-9]{40}$/.test(sha)||control.owner_stopped)return control;
  const release=control.paused && control.max_remembered && control.source==='release-launch-bootstrap' &&
    control.reason==='NEW_RELEASE_AWAITING_OWNER_LAUNCH';
  const live=!control.paused && control.max_autonomy;
  // Never compete with a deployment that is still swapping its Worker.
  if(!release&&!live)return control;
  const same=sha===control.launch_approved_sha;
  if(live && same && (control.max2_cutover || control.max2_one_click_intent?.expiresAt>Date.now()))return control;
  const launch=prepare || (await import('./launch-readiness.js')).prepareAutonomyLaunch;
  const result=await launch(env,{repository}).catch(()=>null);
  const r=result?.readiness;
  if(!result?.ok || !r?.launch_ready || r.candidate_sha!==sha || !/^[a-f0-9]{64}$/.test(r.gate_digest||''))
    return readAutonomyControl(env.DB);
  try{
    return await setAutonomyControl(env.DB,{source:'verified-release-restore',reason:'owner-max-autonomy',
      expected_updated_at:control.updated_at,paused:false,max_autonomy:true,launch_approved_sha:sha,
      launch_approved_at:r.evaluated_at||new Date().toISOString(),launch_gate_digest:r.gate_digest});
  }catch(error){
    if(error.code!=='AUTONOMY_CONTROL_CHANGED')throw error;
    return readAutonomyControl(env.DB);
  }
}

// An exact terminal job releases only its own slot. An outstanding receipt,
// an interrupted job or a concurrent owner stop cannot be interpreted as success.
export async function advanceCompletedLocalMission({env,control,owner,signal,now=Date.now()}){
  const policy=localPolicy(env,control),grant=control.max2_cutover;
  if(!policy||signal?.aborted||!owner||control.paused||!control.max_autonomy||
      grant?.executionPolicy!=='LOCAL_ONLY'||grant.repairRevisionDigest||
      grant.ownerControlVersion!==control.owner_control_version||grant.workerSha!==control.launch_approved_sha||
      grant.launchGateDigest!==control.launch_gate_digest||control.max2_one_click_review?.jobId!==grant.jobId)return control;
  const job=await env.DB.prepare('SELECT id,status,updated_at FROM dev_jobs WHERE id=?').bind(grant.jobId).first();
  if(!job||!['COMPLETED','DONE_VERIFIED'].includes(job.status)||signal?.aborted)return control;
  if(control.max2_continuity?.deliveryRun){
    const {deliveryProjection}=await import('./max2-delivery.js');
    const active=await deliveryProjection(env,control);
    if(active.max2_delivery==='AWAIT_EXACT_CI')return control;
  }
  const next={...control,updated_at:Math.max(now,control.updated_at+1),
    max2_continuity:{...control.max2_continuity,schema:'mel.max2.continuity/v1',ownerVersion:control.owner_control_version,policy}};
  delete next.max2_cutover;
  delete next.max2_one_click_review;
  delete next.max2_candidate_authorization;
  next.max2_one_click_intent=makeMax2OneClickIntent(policy,next,now);
  if(!next.max2_one_click_intent)return control;
  const [,seen,status,,metadata]=autonomyControlCasValues(control,{exact:true});
  await env.DB.prepare(`UPDATE dev_bridge_state SET last_seen=?,metadata_json=?
    WHERE bridge_id='mel-autonomy-control' AND last_seen=? AND status=? AND metadata_json=?
    AND EXISTS (SELECT 1 FROM dev_jobs WHERE id=? AND status=? AND updated_at=?)
    AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND status=? AND last_seen>?)
    AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND COALESCE(upper(status),'') NOT IN ('CLEAR','RUNNING'))`)
    .bind(next.updated_at,JSON.stringify(next),seen,status,metadata,job.id,job.status,job.updated_at,
      AUTONOMY_RUNTIME_LEASE_KEY,'LEASED:'+owner,now,MAINTENANCE_FENCE_ID).run();
  return readAutonomyControl(env.DB);
}
