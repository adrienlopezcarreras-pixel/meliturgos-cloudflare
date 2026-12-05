// Pure lab-only adapter from the existing Work-DAG completion receipt to
// the MAX2 mission identity. It never writes, runs nodes, dispatches or releases.
import {verifyWorkDag,workMissionReceipt,WORK_DAG_STATUS,WORK_NODE_STATUS} from '../work/work-dag.js';
const wait=code=>({kind:'WAIT',code});
const ID=/^[A-Za-z0-9_.:-]{1,180}$/;
const SHA=/^[a-f0-9]{40}$/i;
export async function readMax2WorkDagReceiptContractLab(dag,{missionJobId,candidateBranch,candidateSha}={}){
 if(!dag||typeof dag!=='object'||Array.isArray(dag)
  ||typeof missionJobId!=='string'||!ID.test(missionJobId)
  ||typeof candidateBranch!=='string'||!candidateBranch.startsWith('candidate/')
  ||typeof candidateSha!=='string'||!SHA.test(candidateSha))return wait('MAX2_WORK_DAG_EXPECTED_IDENTITY_INVALID');
 if(dag.job_id!==missionJobId)return wait('MAX2_WORK_DAG_JOB_MISMATCH');
 if(dag.candidate_branch!==candidateBranch||dag.candidate_sha!==candidateSha)return wait('MAX2_WORK_DAG_CANDIDATE_MISMATCH');
 let receipt;
 try{
  if(await verifyWorkDag(dag)!==true)return wait('MAX2_WORK_DAG_INTEGRITY_INVALID');
  receipt=await workMissionReceipt(dag);
 }catch{return wait('MAX2_WORK_DAG_INTEGRITY_INVALID');}
 if(receipt.status!=='COMPLETED'||dag.status!==WORK_DAG_STATUS.COMPLETED
  ||!Array.isArray(dag.nodes)||dag.nodes.length===0
  ||dag.nodes.some(n=>n.status!==WORK_NODE_STATUS.COMPLETED)
  ||!Array.isArray(dag.artifacts)||dag.artifacts.length===0)return wait('MAX2_WORK_DAG_NOT_COMPLETED');
 return {kind:'MAX2_WORK_DAG_RECEIPT_VALIDATED',labOnly:true,productionReadiness:false,
  jobId:missionJobId,workDagId:dag.id,candidateBranch,candidateSha,
  nodeCount:dag.nodes.length,artifactCount:dag.artifacts.length,
  completionStatus:'COMPLETED',integrityVerified:true,
  providerReceiptVerified:false,candidateCiVerified:false,releaseAuthorized:false};
}
