import test from 'node:test';
import assert from 'node:assert/strict';
import {spawnSync} from 'node:child_process';
import {inspectCloudDelivery as inspect} from '../src/max3/cloud-delivery.js';
const repo={full_name:'adrienlopezcarreras-pixel/meliturgos-cloudflare'};
const base='a'.repeat(40),sha='b'.repeat(40),id='MEL-AUDIT-02';
const patch='diff --git a/a b/a\n--- a/a\n+++ b/a\n@@ -1 +1 @@\n-x\n+y\n';
const job=(id,name,head_branch='main',head_sha=sha)=>({id,repository:repo,head_sha,head_branch,
  path:'.github/workflows/'+name+'.yml',conclusion:'success',status:'completed',event:'workflow_dispatch'});
const sample={
  run:job(1,'max3-cloud','main',base),
  receipt:{id,sha:base,run_id:1,status:'PROPOSAL_TESTED'},
  report:{id,sha:base,run:'1',outcome:'PROPOSAL_TESTED',tests:['tests/demo.test.mjs']},
  patch,prDiff:patch,mergedDiff:patch,
  pr:{number:4,merged:true,base:{ref:'main',repo,sha:base},head:{repo,sha:'c'.repeat(40)},merge_commit_sha:sha},
  ci:job(2,'full-candidate-ci','candidate/mel-clean-autonomy'),
  release:job(3,'deploy-cloudflare-release'),
  evidence:{actor:'independent-check',stage:'PRODUCTION_VERIFIED',status:'DONE_VERIFIED',source_sha:sha,
    evidence:{roadmap_id:id,run_id:1,pr_number:4,release_run_id:3,real_test_passed:true}}
};
test('each missing link stops at the last confirmed step',()=>{
  for(const [key,stage] of Object.entries({run:'UNCONFIRMED',receipt:'UNCONFIRMED',report:'UNCONFIRMED',
    patch:'PROPOSAL_TESTED',prDiff:'PROPOSAL_TESTED',pr:'PROPOSAL_TESTED',mergedDiff:'PULL_REQUEST',
    ci:'MERGED',release:'CI_PASSED',evidence:'RELEASE_RUN_SUCCEEDED'})){
    const r=inspect({...sample,[key]:null});
    assert.equal(r.stage,stage,key);
    assert.equal(r.delivered,false);
  }
  assert.equal(inspect(sample).delivered,true);
});
test('a tested baseline cannot be converted into a delivery by unrelated later proofs',()=>{
  assert.equal(inspect({...sample,receipt:{...sample.receipt,status:'TESTED'},
    report:{...sample.report,outcome:'TESTED'}}).stage,'TESTED');
});
test('reject mixed revisions, foreign evidence, skipped jobs and release drills',()=>{
  for(const [key,delta] of [
    ['run',{event:'pull_request'}],['run',{repository:{full_name:'fork'}}],['receipt',{run_id:2}],
    ['report',{tests:[]}],['pr',{merged:false}],['ci',{head_sha:base}],['ci',{conclusion:'skipped'}],
    ['release',{head_sha:base}],['release',{conclusion:'failure'}],['evidence',{actor:'release-bootstrap'}],
    ['evidence',{evidence:{...sample.evidence.evidence,roadmap_id:'MEL-LIFE-01'}}]
  ]) assert.equal(inspect({...sample,[key]:{...sample[key],...delta}}).delivered,false,key);
});
test('offline command fails closed without echoing input',()=>{
  for(const [input,status] of [['invalid private text',2],['{}',1],[JSON.stringify(sample),0]]){
    const r=spawnSync(process.execPath,['scripts/inspect-max3-delivery.mjs'],{input,encoding:'utf8'});
    assert.equal(r.status,status);
    assert.doesNotMatch(r.stdout+r.stderr,/private|diff --git/);
  }
});
