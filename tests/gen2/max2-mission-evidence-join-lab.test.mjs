import test from 'node:test';
import assert from 'node:assert/strict';
import {joinMax2MissionEvidenceLab} from '../../src/evolution/max2-mission-evidence-join-lab.js';

const sha='a'.repeat(40),missionId='max2-synthetic-mission';
const activeMission={id:'job-01',updated_at:120,status:'TEACHER_APPROVED',handoff_contract:{
 state:'SHAPE_VALIDATED',lab_only:true,production_readiness:false,
 candidate_branch:'candidate/mel-clean-autonomy',candidate_sha:sha
}};
const checkpoint={kind:'OBSERVED',state:{
 schema:'mel.max2.shared-checkpoint/v1',missionId,revision:4,
 plan:{jobId:'job-01',jobRevision:120,authorizedSha:'b'.repeat(40)},
 proofs:[{phase:'INSPECT'},{phase:'PLAN'},{phase:'IMPLEMENT'},{phase:'QUALIFY'}]
},projection:{kind:'SYNTHETIC_MISSION_QUALIFIED',jobId:'job-01',candidateSha:sha,
 proofCount:4,actualNeurons:150}};
const receiptReconciliation={kind:'RECEIPT_RECONCILIATION_OBSERVED',missionId,
 steps:[
  {phase:'PLAN',status:'SETTLED',reconciliation:'SYNTHETIC_SETTLEMENT_RECORDED',syntheticActualNeurons:80,syntheticEvidenceDigest:'1'.repeat(64)},
  {phase:'IMPLEMENT',status:'SETTLED',reconciliation:'SYNTHETIC_SETTLEMENT_RECORDED',syntheticActualNeurons:70,syntheticEvidenceDigest:'2'.repeat(64)}
 ],cancellation:null,syntheticOnly:true,productionReceiptEvidence:false,
 automaticRetryAllowed:false,automaticSettlementAllowed:false,providerDispatchAllowed:false};
const workDagReceipt={kind:'MAX2_WORK_DAG_RECEIPT_VALIDATED',labOnly:true,productionReadiness:false,
 jobId:'job-01',workDagId:'dag-01',candidateBranch:'candidate/mel-clean-autonomy',candidateSha:sha,
 nodeCount:3,artifactCount:2,completionStatus:'COMPLETED',integrityVerified:true,
 providerReceiptVerified:false,candidateCiVerified:false,releaseAuthorized:false};
const join=patch=>joinMax2MissionEvidenceLab({activeMission,deployedSha:'b'.repeat(40),checkpoint,receiptReconciliation,workDagReceipt,...patch});

test('joins four phase proofs, two settled lab receipts and exact Work-DAG to the same mission SHA',()=>{
 const result=join({});
 assert.deepEqual(result,{kind:'MAX2_MISSION_EVIDENCE_JOINED',labOnly:true,productionReadiness:false,
  jobId:'job-01',candidateBranch:'candidate/mel-clean-autonomy',candidateSha:sha,workDagId:'dag-01',
  phaseProofCount:4,syntheticReceiptCount:2,syntheticActualNeurons:150,checkpointRevision:4,
  checkpointMissionId:missionId,integrityVerified:true,providerReceiptVerified:false,candidateCiVerified:false,releaseAuthorized:false});
 assert.equal(JSON.stringify(result).includes('syntheticEvidenceDigest'),false);
});
test('refuses a mission whose handoff was not validated or whose status is not dispatchable',()=>{
 assert.equal(join({activeMission:{...activeMission,status:'CANCELLED'}}).code,'MAX2_JOIN_MISSION_IDENTITY_INVALID');
 assert.equal(join({activeMission:{...activeMission,handoff_contract:{state:'NOT_READY'}}}).code,'MAX2_JOIN_HANDOFF_NOT_VALIDATED');
});
test('refuses checkpoint from another mission, revision, or candidate',()=>{
 assert.equal(join({checkpoint:{...checkpoint,state:{...checkpoint.state,missionId:'other'}}}).code,'MAX2_JOIN_CHECKPOINT_NOT_QUALIFIED');
 assert.equal(join({checkpoint:{...checkpoint,state:{...checkpoint.state,plan:{...checkpoint.state.plan,jobRevision:121}}}}).code,'MAX2_JOIN_CHECKPOINT_NOT_QUALIFIED');
 assert.equal(join({checkpoint:{...checkpoint,projection:{...checkpoint.projection,candidateSha:'c'.repeat(40)}}}).code,'MAX2_JOIN_CHECKPOINT_NOT_QUALIFIED');
 assert.equal(join({deployedSha:'c'.repeat(40)}).code,'MAX2_JOIN_CHECKPOINT_NOT_QUALIFIED');
});
test('refuses a Work-DAG receipt from another job, branch, candidate or release state',()=>{
 assert.equal(join({workDagReceipt:{...workDagReceipt,jobId:'other'}}).code,'MAX2_JOIN_WORK_DAG_RECEIPT_MISMATCH');
 assert.equal(join({workDagReceipt:{...workDagReceipt,candidateBranch:'candidate/other'}}).code,'MAX2_JOIN_WORK_DAG_RECEIPT_MISMATCH');
 assert.equal(join({workDagReceipt:{...workDagReceipt,releaseAuthorized:true}}).code,'MAX2_JOIN_WORK_DAG_RECEIPT_MISMATCH');
});
test('refuses unresolved, cancelled, real-looking or incomplete receipt evidence',()=>{
 assert.equal(join({receiptReconciliation:{...receiptReconciliation,steps:[...receiptReconciliation.steps.slice(0,1),{...receiptReconciliation.steps[1],status:'STARTED'}]}}).code,'MAX2_JOIN_RECEIPT_NOT_SETTLED');
 assert.equal(join({receiptReconciliation:{...receiptReconciliation,cancellation:{status:'SYNTHETIC_CANCELLED'}}}).code,'MAX2_JOIN_RECEIPT_RECONCILIATION_INVALID');
 assert.equal(join({receiptReconciliation:{...receiptReconciliation,productionReceiptEvidence:true}}).code,'MAX2_JOIN_RECEIPT_RECONCILIATION_INVALID');
});
test('refuses any evidence set missing a phase proof or Work-DAG completion',()=>{
 assert.equal(join({checkpoint:{...checkpoint,state:{...checkpoint.state,revision:3,proofs:checkpoint.state.proofs.slice(0,3)}}}).code,'MAX2_JOIN_CHECKPOINT_NOT_QUALIFIED');
 assert.equal(join({workDagReceipt:{...workDagReceipt,integrityVerified:false}}).code,'MAX2_JOIN_WORK_DAG_RECEIPT_MISMATCH');
});
