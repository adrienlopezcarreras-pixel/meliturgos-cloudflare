import test from 'node:test';
import assert from 'node:assert/strict';
import {persistMax2ResilienceCheckpoint,resumeMax2ResilienceCheckpoint,
 classifyMax2RepeatedFailure,selectMax2AuthorizedAlternative} from '../../src/evolution/max2-resilience.js';

const digest='a'.repeat(64), sha='b'.repeat(40);

test('C21-C22 checkpoint and interruption reconciliation are CAS-shaped and idempotent',()=>{
  const checkpoint={integrityDigest:digest,phase:'IMPLEMENT',revision:3};
  assert.equal(persistMax2ResilienceCheckpoint({jobId:'job',candidateSha:sha,phase:'IMPLEMENT',
    nextCheckpoint:checkpoint,ownerStopped:false}).kind,'MAX2_RESILIENCE_CHECKPOINT_READY');
  assert.equal(persistMax2ResilienceCheckpoint({jobId:'job',candidateSha:sha,phase:'IMPLEMENT',
    nextCheckpoint:checkpoint,ownerStopped:true}).code,'MAX2_RESILIENCE_CHECKPOINT_INVALID');
  assert.equal(resumeMax2ResilienceCheckpoint({current:checkpoint,inFlight:{operation:'a'},
    resumedFrom:{operation:'a'}}).replay,false);
  assert.equal(resumeMax2ResilienceCheckpoint({current:checkpoint,inFlight:{operation:'a'},
    resumedFrom:{operation:'b'}}).code,'MAX2_RESILIENCE_INFLIGHT_CONFLICT');
});

test('C23-C25 repeated failures use bounded backoff and authorized alternatives',()=>{
  const first=classifyMax2RepeatedFailure({code:'MAX2_LOCAL_RESULT_UNVERIFIED',details:{nodeId:'n1'},round:1,maxRounds:5});
  assert.equal(first.kind,'MAX2_RESILIENCE_RETRY_ALLOWED');
  assert.equal(first.backoffMs,250);
  const repeated=classifyMax2RepeatedFailure({code:'MAX2_LOCAL_RESULT_UNVERIFIED',details:{nodeId:'n1'},
    history:[{fingerprint:first.fingerprint}],round:2,maxRounds:5});
  assert.equal(repeated.kind,'MAX2_RESILIENCE_ALTERNATIVE_REQUIRED');
  assert.equal(classifyMax2RepeatedFailure({code:'MAX2_OWNER_STOP',ownerStopped:true}).code,'MAX2_OWNER_STOP');
  assert.equal(selectMax2AuthorizedAlternative({authorizedStrategies:['LOCAL_PRIMARY','LOCAL_SECONDARY'],
    currentStrategy:'LOCAL_PRIMARY'}).strategy,'LOCAL_SECONDARY');
  assert.equal(selectMax2AuthorizedAlternative({authorizedStrategies:['LOCAL_PRIMARY'],
    currentStrategy:'LOCAL_PRIMARY'}).code,'MAX2_RESILIENCE_ALTERNATIVE_EXHAUSTED');
});
