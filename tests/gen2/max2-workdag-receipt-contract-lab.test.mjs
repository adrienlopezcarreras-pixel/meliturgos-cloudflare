import test from 'node:test';
import assert from 'node:assert/strict';
import {D1DevJobRepository} from '../../src/dev/d1-dev-job-repository.js';
import {createWorkDag,DevJobWorkDagStore,WorkDagRunner} from '../../src/work/work-dag.js';
import {readMax2WorkDagReceiptContractLab} from '../../src/evolution/max2-workdag-receipt-contract-lab.js';

const sha='a'.repeat(40),branch='candidate/mel-clean-autonomy';
async function setup({id='max2-workdag-job',candidateSha=sha}={}){
 const repository=new D1DevJobRepository(null);
 const job=await repository.create({id,goal:'MAX2 Work-DAG receipt contract'});
 await repository.update(job.id,{candidate_branch:branch});
 const store=new DevJobWorkDagStore(repository,job.id);
 const dag=createWorkDag({jobId:job.id,goal:'bounded MAX2 execution',candidateBranch:branch,candidateSha,
  nodes:[{id:'inspect',kind:'TASK',idempotent:true}]});
 await store.save(dag);
 return {repository,job,store,dag};
}
async function complete(fixture){
 const runner=new WorkDagRunner({store:fixture.store,expectedCandidateSha:sha,
  executors:{TASK:async node=>({artifacts:[{digest:'b'.repeat(64),node:node.id}]})}});
 return runner.run();
}

test('MAX2 accepts only a complete, intact Work-DAG receipt for the exact mission and candidate',async()=>{
 const f=await setup(),done=await complete(f);
 const result=await readMax2WorkDagReceiptContractLab(done,{missionJobId:f.job.id,candidateBranch:branch,candidateSha:sha});
 assert.deepEqual(result,{kind:'MAX2_WORK_DAG_RECEIPT_VALIDATED',labOnly:true,productionReadiness:false,
  jobId:f.job.id,workDagId:done.id,candidateBranch:branch,candidateSha:sha,nodeCount:1,artifactCount:1,
  completionStatus:'COMPLETED',integrityVerified:true,providerReceiptVerified:false,candidateCiVerified:false,releaseAuthorized:false});
 assert.equal(JSON.stringify(result).includes('bounded MAX2 execution'),false);
});
test('MAX2 refuses an enqueued Work-DAG and does not mistake it for execution',async()=>{
 const f=await setup();
 const persisted=await f.store.load();
 const result=await readMax2WorkDagReceiptContractLab(persisted,{missionJobId:f.job.id,candidateBranch:branch,candidateSha:sha});
 assert.equal(result.kind,'WAIT');assert.equal(result.code,'MAX2_WORK_DAG_NOT_COMPLETED');
});
test('MAX2 refuses Work-DAG receipts bound to another job or candidate',async()=>{
 const f=await setup(),done=await complete(f);
 assert.equal((await readMax2WorkDagReceiptContractLab(done,{missionJobId:'another-job',candidateBranch:branch,candidateSha:sha})).code,'MAX2_WORK_DAG_JOB_MISMATCH');
 assert.equal((await readMax2WorkDagReceiptContractLab(done,{missionJobId:f.job.id,candidateBranch:'candidate/other',candidateSha:sha})).code,'MAX2_WORK_DAG_CANDIDATE_MISMATCH');
 assert.equal((await readMax2WorkDagReceiptContractLab(done,{missionJobId:f.job.id,candidateBranch:branch,candidateSha:'c'.repeat(40)})).code,'MAX2_WORK_DAG_CANDIDATE_MISMATCH');
});
test('MAX2 refuses a modified Work-DAG after completion',async()=>{
 const f=await setup(),done=await complete(f);
 const tampered={...done,goal:'tampered after completion'};
 const result=await readMax2WorkDagReceiptContractLab(tampered,{missionJobId:f.job.id,candidateBranch:branch,candidateSha:sha});
 assert.equal(result.kind,'WAIT');assert.equal(result.code,'MAX2_WORK_DAG_INTEGRITY_INVALID');
});
test('MAX2 refuses missing or malformed expected identity',async()=>{
 const f=await setup(),done=await complete(f);
 assert.equal((await readMax2WorkDagReceiptContractLab(done,{})).code,'MAX2_WORK_DAG_EXPECTED_IDENTITY_INVALID');
 assert.equal((await readMax2WorkDagReceiptContractLab(done,{missionJobId:f.job.id,candidateBranch:'main',candidateSha:sha})).code,'MAX2_WORK_DAG_EXPECTED_IDENTITY_INVALID');
});
