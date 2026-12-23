// Read-only independent join of candidate publication to persisted local
// command records. This is NOT a live execution or release qualification.
import { completedMax2LocalCommand,isMax2LocalOutputComplete } from './max2-local-only-contract.js';
import {verifyWorkDag} from '../work/work-dag.js';
import {planSha256} from '../portability/atomic-dispatch.mjs';
import {isMax2Profile, evaluateOptionalAiResultProof} from '../devices/companion-compute-admission.js';
import {createMax2LocalOperation} from './max2-local-step.js';
import {canonicalProofResponse,localPlanText} from './max2-local-plan-json.js';
import {roadmapPlanResponse} from './max2-roadmap-plan.js';

const invalid=code=>({ok:false,code,releaseAuthorized:false,cloudConsumptionVerified:false});
const digest=v=>typeof v==='string'&&/^[a-f0-9]{64}$/.test(v);
const id=v=>typeof v==='string'&&/^[A-Za-z0-9_.:-]{1,180}$/.test(v);
const same=(a,b)=>JSON.stringify(a)===JSON.stringify(b);

export async function verifyMax2LocalPublicationReceipts(db,job,grant){
 try{
  if(!db?.prepare||grant?.executionPolicy!=='LOCAL_ONLY'||grant.localPublication!==true||
     job?.id!==grant.jobId||!Array.isArray(grant.modelSpecs)||grant.modelSpecs.length!==2)
   return invalid('MAX2_LOCAL_PUBLICATION_AUTHORITY_REQUIRED');
  const j=job.result_json,p=j?.implementation_proposal,dag=j?.work_dag,b=j?.bridge_preparation;
  const proof=p?.max2_receipt_proof,receipt=b?.max2_receipt_proof,records=j?.max2_local_journal;
  const a=dag?.max2_authority;
  const singlePlan=j?.teacher_bridge?.request?.spec?.local_planning_prompt_version===8;
  const planningSpecs=singlePlan?[grant.implementationSpec]:grant.modelSpecs;
  const planCount=planningSpecs.length;
  if(j?.max2_provider_journal?.length||!Array.isArray(records)||records.length<planCount||records.length>planCount+1||
     !Array.isArray(dag?.nodes)||dag.nodes.length!==planCount||dag.status!=='COMPLETED'||dag.max2_execution_policy!=='LOCAL_ONLY'||
     a?.schema!=='mel.max2.dag-authority/v1'||a.executionPolicy!=='LOCAL_ONLY'||a.jobId!==grant.jobId||
     a.candidateSha!==grant.candidateSha||a.workerSha!==grant.workerSha||a.ownerControlVersion!==grant.ownerControlVersion||
     a.teacherRequestId!==grant.teacherRequestId||p?.status!=='READY'||!Array.isArray(p.providers_attempted)||p.providers_attempted.length!==0||
     p.candidate_sha!==grant.candidateSha||p.teacher_request_id!==grant.teacherRequestId||
     !same(p.models_attempted,planningSpecs.map(s=>({model:s.model,modelDigest:s.modelDigest})))||
     proof?.schema!=='mel.max2.planning-publication/v1'||proof.executionPolicy!=='LOCAL_ONLY'||
     proof.dagId!==dag.id||proof.dagDigest!==dag.integrity_sha256||!Array.isArray(proof.receipts)||proof.receipts.length!==planCount||
     receipt?.schema!=='mel.max2.bridge-publication/v1'||receipt.planDigest!==await planSha256(JSON.stringify(p))||
     receipt.publicationDigest!==await planSha256(JSON.stringify({files:job.files_json,tests:job.tests_json}))||
     b?.status!=='READY'||b.candidate_sha!==grant.candidateSha||b.teacher_request_id!==grant.teacherRequestId||
     b.production_deploy_allowed!==false||b.human_release_approval_required!==true)
   return invalid('MAX2_LOCAL_PUBLICATION_BINDING_INVALID');
  if(new Set(grant.modelSpecs.map(s=>s.modelDigest)).size!==2||
     new Set(records.map(r=>r.nodeId)).size!==records.length||
     new Set(records.map(r=>r.operationId)).size!==records.length||
     new Set(records.map(r=>r.commandId)).size!==records.length)return invalid('MAX2_LOCAL_PUBLICATION_DUPLICATE_RECEIPT');
  await verifyWorkDag(dag);
  const authority={jobId:grant.jobId,candidateSha:grant.candidateSha,workerSha:grant.workerSha,
   ownerControlVersion:grant.ownerControlVersion,teacherRequestId:grant.teacherRequestId,policy:'LOCAL_ONLY',jobRevision:job.updated_at};
  async function observe(nodeId,phase,spec,requestDigest,expected){
   const rec=records.find(r=>r.nodeId===nodeId);
   if(!rec||rec.schema!=='mel.max2.local-receipt/v1'||rec.deviceId!==spec.deviceId||
      !id(rec.commandId)||!id(rec.sessionId)||!id(rec.leaseOwner)||!digest(rec.planDigest)||!Number.isSafeInteger(rec.deadlineAt)||
      expected?.receiptId!==rec.operationId||expected?.commandId!==rec.commandId||!digest(expected?.resultDigest))return null;
   const row=await db.prepare('SELECT status,session_id,plan_json,result_json,error_code,created_at,claimed_at,finished_at FROM computer_commands WHERE id=? AND device_id=? LIMIT 1')
    .bind(rec.commandId,spec.deviceId).first();
   if(!row||row.status!=='SUCCEEDED'||row.session_id!==rec.sessionId||
      typeof row.plan_json!=='string'||typeof row.result_json!=='string'||
      await planSha256(row.plan_json)!==rec.planDigest||await planSha256(row.result_json)!==expected.resultDigest||
      !completedMax2LocalCommand(row,rec.deadlineAt)||
      row.created_at<grant.approvedAt||row.finished_at>=grant.expiresAt)return null;
   const plan=JSON.parse(row.plan_json),result=JSON.parse(row.result_json),step=plan.steps?.[0],payload=step?.payload;
   if(plan.schema!=='mel.sovereignty.local-command/v1'||plan.owner_authorized!==true||plan.internal_executor!==true||
      plan.steps?.length!==1||step.action!=='sovereignty.ai.invoke'||payload?.model!==spec.model||
      payload.model_digest!==spec.modelDigest||payload.local_only!==true||!isMax2Profile(payload.required_compute_profile)||
      payload.max_tokens!==spec.outputLimit||payload.owner_inference_deadline_ms!==rec.deadlineAt||
      !evaluateOptionalAiResultProof({plan,result}).ok||!isMax2LocalOutputComplete(result.outputs[0],payload.max_tokens)||
      result.outputs[0].network_scope!=='localhost-only')return null;
   const op=await createMax2LocalOperation({...authority,nodeId,phase,deviceId:spec.deviceId,model:spec.model,
     modelDigest:spec.modelDigest,inputs:{messages:payload.messages,max_tokens:payload.max_tokens,...(payload.schema_mode!==undefined?{schema_mode:payload.schema_mode}:{})}});
   if(op.operationId!==rec.operationId||op.requestDigest!==requestDigest)return null;
   return result.outputs[0].text;
  }
  let chosen=false;
  for(let i=0;i<planCount;i++){
   const n=dag.nodes[i],spec=planningSpecs[i],q=proof.receipts[i],v=n.payload;
   const art={type:'MAX2_RECEIPT',lane:'LOCAL_ONLY',receiptId:q?.receiptId,resultDigest:q?.resultDigest};
   if(n.id!=='max2-plan-'+(i+1)||n.status!=='COMPLETED'||v?.schema!=='mel.max2.receipt-step/v1'||
      v.policy!=='LOCAL_ONLY'||v.phase!=='PLAN'||v.deviceId!==spec.deviceId||v.model!==spec.model||
      v.modelDigest!==spec.modelDigest||v.outputLimit!==spec.outputLimit||!digest(v.requestDigest)||
      q?.nodeId!==n.id||q.model!==spec.model||q.modelDigest!==spec.modelDigest||n.result?.resultDigest!==q.resultDigest||
      n.artifacts?.length!==1||!same(n.artifacts[0],art)||
      dag.artifacts?.filter(x=>x.node_id===n.id).length!==1||!same(dag.artifacts.find(x=>x.node_id===n.id).artifact,art))
    return invalid('MAX2_LOCAL_PLANNING_RECEIPT_INVALID');
   const value=await observe(n.id,'PLAN',spec,v.requestDigest,q);
   if(value===null)return invalid('MAX2_LOCAL_PLANNING_RECEIPT_INVALID');
   // observe() verifies both raw hashes before decoding the selected response.
   if(p.selected?.provider==='ollama-localhost'&&p.selected.model===spec.model){
    try{
     const spec=j.teacher_bridge?.request?.spec;
     const response=spec?.local_roadmap_format===undefined?canonicalProofResponse(value,spec):
      roadmapPlanResponse(value,job,spec,p.inspected_files);
     chosen=p.selected.text===localPlanText(response,spec?.local_planning_prompt_version,p.inspected_files,spec);
    }catch{return invalid('MAX2_LOCAL_SELECTED_PLAN_INVALID');}
   }
  }
  if(!chosen)return invalid('MAX2_LOCAL_SELECTED_PLAN_INVALID');
  const provenance=b.mentor?.provenance,intent=j.max2_implementation_intent;
  if(!provenance||provenance.package_sha256!==receipt.packageDigest||!digest(receipt.packageDigest))
   return invalid('MAX2_LOCAL_PACKAGE_PROVENANCE_INVALID');
  if(provenance.source==='prepared-package'){
   if(intent||records.length!==planCount)return invalid('MAX2_LOCAL_PACKAGE_PROVENANCE_INVALID');
  }else if(provenance.source==='max2-receipt-code'){
   const s=grant.implementationSpec;
   if(records.length!==planCount+1||intent?.schema!=='mel.max2.implementation-intent/v1'||
      intent.executionPolicy!=='LOCAL_ONLY'||intent.nodeId!=='max2-implement-1'||intent.planDigest!==receipt.planDigest||
      intent.model!==s.model||intent.modelDigest!==s.modelDigest||intent.deviceId!==s.deviceId||intent.outputLimit!==s.outputLimit||
      intent.receiptId!==provenance.receiptId||provenance.executionPolicy!=='LOCAL_ONLY'||provenance.model!==s.model||
      provenance.modelDigest!==s.modelDigest||!digest(intent.requestDigest)||
      await observe(intent.nodeId,'IMPLEMENT',s,intent.requestDigest,provenance)===null)
    return invalid('MAX2_LOCAL_IMPLEMENTATION_RECEIPT_INVALID');
  }else return invalid('MAX2_LOCAL_PACKAGE_PROVENANCE_INVALID');
  return {ok:true,code:'MAX2_LOCAL_PUBLICATION_RECEIPTS_VERIFIED',receiptCount:records.length,
   releaseAuthorized:false,cloudConsumptionVerified:false};
 }catch{return invalid('MAX2_LOCAL_PUBLICATION_PROOF_UNCONFIRMED');}
}
