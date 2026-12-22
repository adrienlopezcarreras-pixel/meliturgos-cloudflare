import test from 'node:test';
import assert from 'node:assert/strict';
import {previousCoderFeedback,matchesVerifiedCoderCandidateCi} from '../../src/learning/max2-coder-feedback.js';
import {roadmapContractRevision} from '../../src/roadmap/roadmap-code-contracts.js';

test('current mission observations do not hide earlier coder feedback', async () => {
 const id='MEL-FOUNDER-02', revision=roadmapContractRevision(id);
 const job={id:'current',requested_by:'mel-autonomy',optional_context:{roadmap_id:id,roadmap_contract_revision:revision}};
 const operationId='local-'+'a'.repeat(64);
 const evidence_json=JSON.stringify({schema:'mel.max2.coder-observation/v1',operationId,
  resultDigest:'b'.repeat(64),modelDigest:'c'.repeat(64),issue:'SYNTAX',validation:{validated:false}});
 const rows=['current','previous'].map(job_id=>({id:'max2-coder-'+operationId,job_id,evidence_json}));
 const db={prepare(sql){
  return {bind(kind,goal,outcome,excluded){
   assert.equal(goal,id+'@'+revision);
   assert.equal(outcome,'OBSERVED');
   return {first:async()=>rows.find(row=>!sql.includes('job_id<>?')||row.job_id!==excluded)};
  }};
 }};
 assert.equal(await previousCoderFeedback(db,job),'SYNTAX');
 rows.pop();
 assert.equal(await previousCoderFeedback(db,job),null);
});

test('verified coder learning requires exact candidate CI identity',()=>{
 const candidate={sha:'a'.repeat(40),branch:'candidate/max2-learning'};
 const proof={verified:true,workflow:'full-candidate-ci',conclusion:'success',run_id:42,head_sha:candidate.sha,head_branch:candidate.branch};
 assert.equal(matchesVerifiedCoderCandidateCi(candidate,proof),true);
 for(const change of [{verified:false},{workflow:'other'},{conclusion:'failure'},{run_id:0},{run_id:'42'},{head_sha:'b'.repeat(40)},{head_branch:'candidate/other'}]){
  assert.equal(matchesVerifiedCoderCandidateCi(candidate,{...proof,...change}),false);
 }
 assert.equal(matchesVerifiedCoderCandidateCi(candidate,null),false);
 assert.equal(matchesVerifiedCoderCandidateCi({...candidate,branch:'main'},{...proof,head_branch:'main'}),false);
});
