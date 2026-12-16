import test from 'node:test';
import assert from 'node:assert/strict';
import {readMax2BridgeHandoffContractLab} from '../../src/evolution/max2-bridge-handoff-contract-lab.js';

const sha='a'.repeat(40);
const requestId='teacher-request-01';
const path='src/example.js';
function job(){
 return {
  id:'job-01',requested_by:'mel-autonomy',status:'TEACHER_APPROVED',
  result_json:{
   teacher_bridge:{status:'ANSWERED',request:{request_id:requestId,candidate:{branch:'candidate/mel-clean-autonomy'}},review:{request_id:requestId,verdict:'APPROVE_PLAN',development_allowed:true}},
   implementation_proposal:{status:'READY',schema:'mel.approved-implementation-proposal',version:2,
    teacher_request_id:requestId,candidate_branch:'candidate/mel-clean-autonomy',candidate_sha:sha,
    production_touched:false,candidate_write_performed:false,inspected_files:[{path:'src/source.js',sha:'b'.repeat(40)}]},
   bridge_preparation:{status:'READY',schema:'mel.dev-bridge-package',version:1,
    teacher_request_id:requestId,candidate_branch:'candidate/mel-clean-autonomy',candidate_sha:sha,
    source_files:['src/source.js'],files:[path],tests:['unit'],production_deploy_allowed:false,human_release_approval_required:true}
  },
  files_json:[{path,content:'export const answer = 42;'}],
  tests_json:[{name:'unit',command:'node --test tests/example.test.mjs'}]
 };
}

test('validates existing Teacher, implementation, bridge, SHA and bounded payload contract without exposing contents',()=>{
 const result=readMax2BridgeHandoffContractLab(job());
 assert.deepEqual(result,{kind:'HANDOFF_CONTRACT_VALIDATED',labOnly:true,productionReadiness:false,
  jobId:'job-01',teacherRequestId:requestId,candidateBranch:'candidate/mel-clean-autonomy',candidateSha:sha,
  fileCount:1,testCount:1,productionDeployAllowed:false,humanReleaseApprovalRequired:true});
 assert.equal(JSON.stringify(result).includes('export const answer'),false);
});
test('refuses a mission status that the existing bridge dispatcher cannot claim',()=>{
 const x=job();x.status='CANCELLED';
 assert.equal(readMax2BridgeHandoffContractLab(x).code,'MAX2_HANDOFF_JOB_INVALID');
 const y=job();y.status='QUEUED';
 assert.equal(readMax2BridgeHandoffContractLab(y).code,'MAX2_HANDOFF_JOB_INVALID');
});
test('refuses missing or non-approved Teacher authority and exact branch mismatch',()=>{
 const x=job();x.result_json.teacher_bridge.review.development_allowed=false;
 assert.equal(readMax2BridgeHandoffContractLab(x).code,'MAX2_HANDOFF_TEACHER_APPROVAL_INVALID');
 const requestMismatch=job();requestMismatch.result_json.teacher_bridge.review.request_id='other-request';
 assert.equal(readMax2BridgeHandoffContractLab(requestMismatch).code,'MAX2_HANDOFF_TEACHER_APPROVAL_INVALID');
 const branchMismatch=job();branchMismatch.result_json.teacher_bridge.request.candidate.branch='candidate/other';
 assert.equal(readMax2BridgeHandoffContractLab(branchMismatch).code,'MAX2_HANDOFF_IMPLEMENTATION_INVALID');
});
test('refuses branch or SHA mismatch across implementation and bridge package',()=>{
 const x=job();x.result_json.bridge_preparation.candidate_sha='b'.repeat(40);
 assert.equal(readMax2BridgeHandoffContractLab(x).code,'MAX2_HANDOFF_BRIDGE_PACKAGE_INVALID');
});
test('refuses any synthetic package and any attempt to mark production deployment allowed',()=>{
 const x=job();x.result_json.max2_synthetic_only=true;
 assert.equal(readMax2BridgeHandoffContractLab(x).code,'MAX2_SYNTHETIC_PACKAGE_CANNOT_BE_PUBLISHED');
 const y=job();y.result_json.bridge_preparation.production_deploy_allowed=true;
 assert.equal(readMax2BridgeHandoffContractLab(y).code,'MAX2_HANDOFF_BRIDGE_PACKAGE_INVALID');
});
test('refuses path traversal, oversized payload, missing regression and mismatched file inventory',()=>{
 const badPath=job();badPath.files_json[0].path='../worker.js';
 assert.equal(readMax2BridgeHandoffContractLab(badPath).code,'MAX2_HANDOFF_PAYLOAD_INVALID');
 const missingTest=job();missingTest.tests_json=[];
 assert.equal(readMax2BridgeHandoffContractLab(missingTest).code,'MAX2_HANDOFF_PAYLOAD_INVALID');
 const mismatch=job();mismatch.result_json.bridge_preparation.files=['src/other.js'];
 assert.equal(readMax2BridgeHandoffContractLab(mismatch).code,'MAX2_HANDOFF_FILE_LIST_MISMATCH');
 const extra=job();extra.files_json.push({path:'src/extra.js',content:'x'});
 assert.equal(readMax2BridgeHandoffContractLab(extra).code,'MAX2_HANDOFF_FILE_LIST_MISMATCH');
 const sourceMismatch=job();sourceMismatch.result_json.bridge_preparation.source_files=['src/other.js'];
 assert.equal(readMax2BridgeHandoffContractLab(sourceMismatch).code,'MAX2_HANDOFF_SOURCE_LIST_MISMATCH');
 const testMismatch=job();testMismatch.tests_json[0].name='other';
 assert.equal(readMax2BridgeHandoffContractLab(testMismatch).code,'MAX2_HANDOFF_TEST_LIST_INVALID');
 const huge=job();huge.files_json[0].content='x'.repeat(200001);
 assert.equal(readMax2BridgeHandoffContractLab(huge).code,'MAX2_HANDOFF_PAYLOAD_INVALID');
});

test('malformed bridge test inventory returns WAIT rather than throwing',()=>{
 for(const bad of [undefined,null,{},'unit',42]) {
  const x=job();x.result_json.bridge_preparation.tests=bad;
  assert.equal(readMax2BridgeHandoffContractLab(x).code,'MAX2_HANDOFF_TEST_LIST_INVALID');
 }
});
test('duplicate bridge inventories cannot conceal missing payload, source or test entries',()=>{
 const f=job();f.files_json.push({path:'src/second.js',content:'x'});f.result_json.bridge_preparation.files=[path,path];
 assert.equal(readMax2BridgeHandoffContractLab(f).code,'MAX2_HANDOFF_FILE_LIST_MISMATCH');
 const s=job();s.result_json.implementation_proposal.inspected_files.push({path:'src/second.js',sha:'b'.repeat(40)});s.result_json.bridge_preparation.source_files=['src/source.js','src/source.js'];
 assert.equal(readMax2BridgeHandoffContractLab(s).code,'MAX2_HANDOFF_SOURCE_LIST_MISMATCH');
 const t=job();t.tests_json.push({name:'second',command:'node --test tests/second.test.mjs'});t.result_json.bridge_preparation.tests=['unit','unit'];
 assert.equal(readMax2BridgeHandoffContractLab(t).code,'MAX2_HANDOFF_TEST_LIST_INVALID');
});
