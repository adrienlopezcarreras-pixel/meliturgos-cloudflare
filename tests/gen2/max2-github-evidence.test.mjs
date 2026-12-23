import test from 'node:test';
import assert from 'node:assert/strict';
import {classifyMax2GitHubError,validateMax2GitHubResponseSchema,reconcileMax2GitHubWrite} from '../../src/evolution/repair-github-json.js';
import {requireMax2ActualDiff,correlateMax2MissionEvidence,classifyMax2Completion} from '../../src/evolution/max2-evidence.js';

test('C26-C29 classify GitHub responses and reconcile ambiguous writes',()=>{
  assert.equal(classifyMax2GitHubError({status:503}).recoverable,true);
  assert.equal(classifyMax2GitHubError({status:403}).recoverable,false);
  assert.equal(validateMax2GitHubResponseSchema({id:1,head_sha:'a'.repeat(40)},{kind:'run'}).ok,true);
  assert.equal(validateMax2GitHubResponseSchema({id:'bad'},{kind:'run'}).code,'GITHUB_RUN_SCHEMA_INVALID');
  assert.equal(reconcileMax2GitHubWrite({requestedSha:'a'.repeat(40),remoteSha:'a'.repeat(40),
    expectedHeadSha:'a'.repeat(40)}).kind,'MATCHED');
  assert.equal(reconcileMax2GitHubWrite({requestedSha:'a'.repeat(40),remoteSha:'b'.repeat(40),
    expectedHeadSha:'c'.repeat(40)}).code,'GITHUB_AMBIGUOUS_WRITE');
});

test('C30-C33 require actual correlated diff and reject stale or no-op completion',()=>{
  const sha='a'.repeat(40),digest='b'.repeat(64);
  assert.equal(requireMax2ActualDiff({baseSha:sha,candidateSha:'b'.repeat(40),
    files:[{path:'src/a.js',content:'x'}],patch:'diff',ciSha:'b'.repeat(40)}).kind,'MAX2_ACTUAL_DIFF_VERIFIED');
  assert.equal(requireMax2ActualDiff({baseSha:sha,candidateSha:sha,files:[{path:'a',content:'x'}],patch:'diff'}).code,'MAX2_IMPLEMENTATION_DIFF_UNVERIFIED');
  assert.equal(correlateMax2MissionEvidence({missionDigest:digest,planDigest:digest,batchDigest:digest,
    commitSha:sha,testSha:'b'.repeat(40),receiptDigests:[digest]}).code,'MAX2_STALE_CI_EVIDENCE');
  assert.equal(classifyMax2Completion({kind:'IMPLEMENT',actualDiffVerified:false,candidateSha:sha,objectiveVerified:true}).code,'MAX2_NOOP_OR_UNPROVEN_COMPLETION');
  assert.equal(classifyMax2Completion({kind:'VERIFY_EXISTING',candidateSha:sha,objectiveVerified:false}).code,'MAX2_VERIFY_EXISTING_NO_FUNCTIONAL_PROOF');
});
