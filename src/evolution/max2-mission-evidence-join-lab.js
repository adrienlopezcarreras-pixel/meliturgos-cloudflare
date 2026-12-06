// Pure lab-only join of sanitized D1 handoff, MAX2 phase checkpoint,
// shared synthetic receipts and the existing Work-DAG completion receipt.
// This is correlation evidence only: never production readiness or release.
const wait=code=>({kind:'WAIT',code});
const ID=/^[A-Za-z0-9_.:-]{1,180}$/;
const SHA=/^[a-f0-9]{40}$/i;
const DIGEST=/^[a-f0-9]{64}$/;
export function joinMax2MissionEvidenceLab({activeMission,deployedSha,checkpoint,receiptReconciliation,workDagReceipt}={}){
 if(!activeMission||typeof activeMission!=='object'||!ID.test(String(activeMission.id||''))
  ||!Number.isSafeInteger(activeMission.updated_at)||activeMission.updated_at<=0
  ||!['TEACHER_APPROVED','READY_FOR_REVIEW'].includes(activeMission.status))return wait('MAX2_JOIN_MISSION_IDENTITY_INVALID');
 const handoff=activeMission.handoff_contract;
 if(handoff?.state!=='SHAPE_VALIDATED'||handoff?.lab_only!==true||handoff?.production_readiness!==false
  ||typeof handoff.candidate_branch!=='string'||!handoff.candidate_branch.startsWith('candidate/')
  ||!SHA.test(String(handoff.candidate_sha||'')))return wait('MAX2_JOIN_HANDOFF_NOT_VALIDATED');
 const cp=checkpoint?.state,projection=checkpoint?.projection;
 if(checkpoint?.kind!=='OBSERVED'||cp?.schema!=='mel.max2.shared-checkpoint/v1'
  ||cp.missionId!==receiptReconciliation?.missionId||cp.plan?.jobId!==activeMission.id
  ||cp.plan?.jobRevision!==activeMission.updated_at||!SHA.test(String(deployedSha||''))||cp.plan?.authorizedSha!==deployedSha
  ||cp.revision!==4||!Array.isArray(cp.proofs)||cp.proofs.length!==4
  ||projection?.kind!=='SYNTHETIC_MISSION_QUALIFIED'||projection.jobId!==activeMission.id
  ||projection.candidateSha!==handoff.candidate_sha||projection.proofCount!==4
  ||!Number.isSafeInteger(projection.actualNeurons)||projection.actualNeurons<0)return wait('MAX2_JOIN_CHECKPOINT_NOT_QUALIFIED');
 if(workDagReceipt?.kind!=='MAX2_WORK_DAG_RECEIPT_VALIDATED'||workDagReceipt.labOnly!==true
  ||workDagReceipt.productionReadiness!==false||workDagReceipt.completionStatus!=='COMPLETED'
  ||workDagReceipt.integrityVerified!==true||workDagReceipt.jobId!==activeMission.id
  ||workDagReceipt.candidateBranch!==handoff.candidate_branch
  ||workDagReceipt.candidateSha!==handoff.candidate_sha
  ||workDagReceipt.providerReceiptVerified!==false||workDagReceipt.candidateCiVerified!==false
  ||workDagReceipt.releaseAuthorized!==false)return wait('MAX2_JOIN_WORK_DAG_RECEIPT_MISMATCH');
 if(receiptReconciliation?.kind!=='RECEIPT_RECONCILIATION_OBSERVED'
  ||receiptReconciliation.syntheticOnly!==true||receiptReconciliation.productionReceiptEvidence!==false
  ||receiptReconciliation.automaticRetryAllowed!==false||receiptReconciliation.automaticSettlementAllowed!==false
  ||receiptReconciliation.providerDispatchAllowed!==false||receiptReconciliation.missionId!==cp.missionId
  ||receiptReconciliation.cancellation!==null||!Array.isArray(receiptReconciliation.steps)
  ||receiptReconciliation.steps.length!==2)return wait('MAX2_JOIN_RECEIPT_RECONCILIATION_INVALID');
 const expected=['PLAN','IMPLEMENT'];
 for(let i=0;i<2;i++){
  const r=receiptReconciliation.steps[i];
  if(r?.phase!==expected[i]||r.status!=='SETTLED'||r.reconciliation!=='SYNTHETIC_SETTLEMENT_RECORDED'
   ||!DIGEST.test(String(r.syntheticEvidenceDigest||''))||!Number.isSafeInteger(r.syntheticActualNeurons)
   ||r.syntheticActualNeurons<0)return wait('MAX2_JOIN_RECEIPT_NOT_SETTLED');
 }
 return {kind:'MAX2_MISSION_EVIDENCE_JOINED',labOnly:true,productionReadiness:false,
  jobId:activeMission.id,candidateBranch:handoff.candidate_branch,candidateSha:handoff.candidate_sha,
  workDagId:workDagReceipt.workDagId,phaseProofCount:cp.proofs.length,
  syntheticReceiptCount:receiptReconciliation.steps.length,
  syntheticActualNeurons:receiptReconciliation.steps.reduce((n,r)=>n+r.syntheticActualNeurons,0),
  checkpointRevision:cp.revision,checkpointMissionId:cp.missionId,
  integrityVerified:true,providerReceiptVerified:false,candidateCiVerified:false,releaseAuthorized:false};
}
