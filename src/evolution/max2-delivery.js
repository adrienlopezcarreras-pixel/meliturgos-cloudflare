import {candidateLaunch,authorizedPackage} from './max2-candidate-qualification.js';
import {readMax2OwnerCutover} from './max2-owner-cutover.js';
const sha=v=>/^[a-f0-9]{40}$/.test(v||'');
const ran=t=>t?.executed===true&&Number.isInteger(t.exit_code);
const equal=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

// Only a result from the actual bridge job on the approved base can select
// either path. A missing result or a publication error is not a failed test.
export function classifyDeliveryTests(bridge,base){
 if(!bridge||bridge.mode!=='GITHUB_CLOUD_BRIDGE'||!sha(base)||!sha(bridge.candidate_sha)||
    !Number.isSafeInteger(bridge.github_run_id)||bridge.github_run_id<1||
    bridge.candidate_branch!=='candidate/mel-clean-autonomy'||!Array.isArray(bridge.applied_files)||
    !Array.isArray(bridge.tests)||!bridge.tests.length)return null;
 if(bridge.status==='REPAIR_REQUIRED'&&bridge.needs_repair===true&&bridge.candidate_sha===base&&
    bridge.applied_files.length===0&&bridge.tests.some(t=>ran(t)&&t.passed===false&&t.exit_code>0&&
     ['check','test','smoke'].includes(t.command)))return 'REPAIR_REAUTHORIZATION_REQUIRED';
 if(bridge.status==='READY_FOR_REVIEW'&&bridge.needs_repair===false&&bridge.candidate_sha!==base&&
    bridge.applied_files.length>0&&bridge.tests.every(t=>ran(t)&&t.passed===true&&t.exit_code===0)&&
    ['check','test'].every(cmd=>bridge.tests.some(t=>t.command===cmd)))return 'AWAIT_EXACT_CI';
 return null;
}

export async function deliveryResult({env,job,bridge,identity}){
 if(job?.status!=='CLAIMED'||job.requested_by!=='mel-autonomy'||identity?.ref!=='refs/heads/main'||
    identity.run_id!==bridge?.github_run_id)return null;
 const decision=classifyDeliveryTests(bridge,identity.sha);
 if(!decision)return null;
 const auth=await readMax2OwnerCutover(env.DB,job,{required:true});
 if(!auth.allowed||auth.grant.workerSha!==identity.sha||!await authorizedPackage(env,auth,job))return null;
 const scope=candidateLaunch(env,JSON.parse(auth.controlRow.metadata_json));
 if(!scope?.deliveryRun||decision==='AWAIT_EXACT_CI'&&!equal(job.files_json.map(f=>f.path),bridge.applied_files))return null;
 return {decision,scope,run:bridge.github_run_id,head:bridge.candidate_sha,request:auth.grant.teacherRequestId};
}

// Read-only projection. Keep model replies, job IDs and the owner credential private.
export async function deliveryProjection(env,control){
 const scope=candidateLaunch(env,control);
 if(!scope?.deliveryRun)return {};
 const waiting={max2_delivery:'WAITING_FOR_TEST_RECEIPT'};
 try{
  const grant=control.max2_cutover;
  if(!grant?.localPublication||!equal(control.max2_one_click_review?.candidateScope,scope))return waiting;
  const row=await env.DB.prepare('SELECT status,result_json FROM dev_jobs WHERE id=?').bind(grant.jobId).first();
  const j=JSON.parse(row.result_json),receipt=j.max2_delivery_result,b=j.dev_bridge;
  if(!receipt||!equal(receipt.scope,scope)||receipt.request!==grant.teacherRequestId||receipt.run!==b?.github_run_id||
     receipt.head!==b.candidate_sha)return waiting;
  // Preserve old receipts without presenting their retired decision as a
  // current instruction. Only a genuinely failed test maps to repair.
  const decision=classifyDeliveryTests(b,scope.workerSha);
  const recorded=receipt.decision==='ASK_LOCAL_COUNCIL'?'REPAIR_REAUTHORIZATION_REQUIRED':receipt.decision;
  if(!decision||recorded!==decision)return waiting;
  if(decision==='REPAIR_REAUTHORIZATION_REQUIRED')return {max2_delivery:decision};
  if(!['READY_FOR_REVIEW','COMMITTED','COMPLETED','DONE_VERIFIED'].includes(row.status))return waiting;
  return {max2_delivery:'AWAIT_EXACT_CI',max2_validated_candidate:receipt.head,max2_bridge_run:receipt.run};
 }catch{return waiting;}
}
