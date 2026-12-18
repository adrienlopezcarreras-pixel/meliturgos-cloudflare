import test from 'node:test';
import assert from 'node:assert/strict';
import {createMax2ProofPlanMessages,isMax2ProofPlan} from '../src/evolution/max2-local-plan-json.js';
import {roadmapCodeContract,roadmapContractRevision} from '../src/roadmap/roadmap-code-contracts.js';

function fixture(bounded=false){
 const target='GEN2-16',id='ROADMAP-PROOF-'+target;
 const contract=roadmapCodeContract(id);
 const bridge={request:{request_id:'teacher-v7',spec:{roadmap_id:id,local_planning_prompt_version:7,
  ...(bounded?{local_proof_transport:'bounded-text-v1'}:{})}},review:{feedback:'Inspect the same source.'}};
 const job={requested_by:'mel-autonomy',goal:'Add an auditable regression for '+target,
  optional_context:{roadmap_id:id,verification_target_id:target,proof_recipe_only:true,
   work_mode:'IMPLEMENT',required_proof:'DIFF_TESTS_EXACT_SHA_CI',roadmap_contract_revision:roadmapContractRevision(id)},
  result_json:{teacher_bridge:bridge}};
 const code={branch:'candidate/mel-clean-autonomy',candidate_sha:'a'.repeat(40),
  files:contract.code_paths.map(path=>({path,excerpt:'export function sample() {}'}))};
 const persist=()=>{
  job.result_json.work_dag={id:'dag-v7',integrity_sha256:'b'.repeat(64)};
  job.result_json.implementation_proposal={schema:'mel.approved-implementation-proposal',version:2,
   status:'READY',decision:'IMPLEMENT',teacher_request_id:bridge.request.request_id,roadmap_id:id,
   candidate_branch:code.branch,candidate_sha:code.candidate_sha,max2_receipt_proof:{
    schema:'mel.max2.planning-publication/v1',executionPolicy:'LOCAL_ONLY',dagId:'dag-v7',dagDigest:'b'.repeat(64)}};
 };
 return {job,bridge,code,persist};
}
for(const bounded of [false,true])test('V7 reconstructs identical request bytes after plan publication and coder intent: '+bounded,()=>{
 const {job,bridge,code,persist}=fixture(bounded);
 assert.equal(isMax2ProofPlan(job),true);
 const initial=createMax2ProofPlanMessages(job,bridge,code);
 persist();
 assert.equal(isMax2ProofPlan(job),false,'not eligible for another initial planning request');
 assert.deepEqual(createMax2ProofPlanMessages(job,bridge,code),initial);
 job.result_json.max2_implementation_intent={schema:'mel.max2.implementation-intent/v1'};
 assert.deepEqual(createMax2ProofPlanMessages(job,bridge,code),initial);
});
test('V7 refuses orphan intent, stale proposal, changed teacher, cloud proof or repair',()=>{
 for(const change of [
  ({job})=>delete job.result_json.implementation_proposal,
  ({job})=>job.result_json.implementation_proposal.status='VERIFY_EXISTING',
  ({job})=>job.result_json.implementation_proposal.teacher_request_id='other',
  ({job})=>job.result_json.implementation_proposal.candidate_sha='c'.repeat(40),
  ({job})=>job.result_json.implementation_proposal.max2_receipt_proof.executionPolicy='METERED_CLOUD',
  ({job})=>job.result_json.implementation_proposal.max2_receipt_proof.dagDigest='c'.repeat(64),
  ({job})=>job.result_json.max2_repair_revision={},
  ({job})=>job.result_json.candidate_ci_failure={},
  ({job})=>job.optional_context.roadmap_contract_revision='old',
  ({job})=>job.result_json.teacher_bridge={request:{request_id:'other',spec:{}}}
 ]){
  const f=fixture();f.persist();f.job.result_json.max2_implementation_intent={};change(f);
  assert.throws(()=>createMax2ProofPlanMessages(f.job,f.bridge,f.code),{code:'MAX2_LOCAL_PLANNING_PROMPT_VERSION_INVALID'});
 }
});
