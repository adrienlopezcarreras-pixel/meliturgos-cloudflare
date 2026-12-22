import test from 'node:test';
import assert from 'node:assert/strict';
import {previousCoderFeedback,matchesVerifiedCoderCandidateCi,rememberVerifiedCoderOutcome,readPinnedVerifiedCoderSuccesses} from '../../src/learning/max2-coder-feedback.js';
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

import {LOCAL_PC_MODEL} from '../../src/models/local-pc-model.js';
test('verified outcomes require independent verification and are idempotent',async()=>{
 const id='MEL-FOUNDER-02',revision=roadmapContractRevision(id),operationId='local-'+'a'.repeat(64);
 const job={id:'job',requested_by:'mel-autonomy',optional_context:{roadmap_id:id,roadmap_contract_revision:revision}};
 const candidate={sha:'b'.repeat(40),branch:'candidate/learning'};
 const proof={verified:true,workflow:'full-candidate-ci',conclusion:'success',run_id:42,head_sha:candidate.sha,head_branch:candidate.branch};
 const e={schema:'mel.max2.coder-observation/v1',operationId,model:LOCAL_PC_MODEL,modelDigest:'c'.repeat(64),resultDigest:'d'.repeat(64),baseCandidateSha:'e'.repeat(40),issue:'PARSED',validation:{validated:false}};
 let stored=null;
 const db={prepare(sql){return {bind(...args){return {
  first:async()=>({job_id:job.id,goal:id+'@'+revision,evidence_json:JSON.stringify(e)}),
  run:async()=>{assert.match(sql,/INSERT OR IGNORE/);if(stored)return {meta:{changes:0}};stored=args;return {meta:{changes:1}};}
 };}};}};
 const input={db,job,operationId,candidate,proof};
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:async()=>false}),false);
 assert.equal(stored,null);
 e.issue='SYNTAX';
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify:async()=>true}),false);
 e.issue='PARSED';
 const verify=async evidence=>evidence.candidateSha===candidate.sha&&evidence.resultDigest===e.resultDigest&&evidence.baseCandidateSha===e.baseCandidateSha;
 const base=e.baseCandidateSha;
 for(const invalid of [undefined,'invalid',candidate.sha]){
  e.baseCandidateSha=invalid;
  assert.equal(await rememberVerifiedCoderOutcome({...input,verify}),false);
  assert.equal(stored,null);
 }
 e.baseCandidateSha=base;
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify}),true);
 assert.equal(stored[0],'max2-verified-'+operationId);
 assert.equal(stored[6],'VERIFIED_CI');
 assert.equal(await rememberVerifiedCoderOutcome({...input,verify}),false);
});

test('verified history excludes duplicate, unchanged and unpinned outcomes',async()=>{
 const operationId='local-'+'a'.repeat(64),modelDigest='b'.repeat(64);
 const evidence={schema:'mel.max2.verified-coder-outcome/v1',operationId,model:LOCAL_PC_MODEL,modelDigest,
  resultDigest:'c'.repeat(64),baseCandidateSha:'d'.repeat(40),candidateSha:'e'.repeat(40),candidateBranch:'candidate/learning',runId:42};
 const row=(e)=>({id:'max2-verified-'+e.operationId,evidence_json:JSON.stringify(e)});
 const rows=[row(evidence),row(evidence),row({...evidence,operationId:'local-'+'f'.repeat(64),baseCandidateSha:evidence.candidateSha}),
  row({...evidence,operationId:'local-'+'1'.repeat(64),modelDigest:'2'.repeat(64)}),
  row({...evidence,operationId:'local-'+'3'.repeat(64),baseCandidateSha:undefined})];
 const db={prepare(sql){assert.match(sql,/LIMIT 200/);return {bind(kind,outcome){assert.equal(outcome,'VERIFIED_CI');return {all:async()=>({results:rows})};}};}};
 const specs=[{model:LOCAL_PC_MODEL,modelDigest}];
 assert.deepEqual(await readPinnedVerifiedCoderSuccesses(db,specs),new Map([[LOCAL_PC_MODEL,1]]));
 assert.equal((await readPinnedVerifiedCoderSuccesses(db,[])).size,0);
});
