import test from 'node:test';
import { readEffectiveReleaseWorkflowSync } from './helpers/effective-release-workflow.mjs';
import assert from 'node:assert/strict';

const workflow = readEffectiveReleaseWorkflowSync();

test('production GEN2-38 model plan proof uses one bounded request and surfaces transport failures', () => {
  const start = workflow.indexOf('GEN_PLAN_CODE="$(curl');
  const end = workflow.indexOf('if [ "$GEN_PLAN_CODE" != "200" ]; then', start);
  assert.ok(start >= 0 && end > start, 'production plan generation gate exists');
  const proof = workflow.slice(start, end);
  assert.match(proof, /--max-time 120/);
  assert.doesNotMatch(proof, /--retry 1 --retry-all-errors/,
    'the fan-out already has bounded provider retries; do not add a second 120s curl retry');
  assert.match(proof, /"id":"work\.plan\.generate"/);
  assert.match(proof, /"maxCandidates":2/);
  assert.match(proof, /--output production-gen2-38-generated\.json/);
  assert.match(proof, /\|\| true\)"/,
    'curl transport failure must reach the explicit sanitized non-200 release gate');
  const failureGateEnd = workflow.indexOf('SAVE_BODY=', end);
  const failureGate = workflow.slice(end, failureGateEnd > end ? failureGateEnd : end + 4000);
  assert.match(failureGate, /GEN2-38 sanitized diagnostic code:/,
    'provider failures must emit only sanitized diagnostic evidence');
  assert.match(failureGate, /Production autonomy proof response withheld from CI logs/,
    'raw provider responses must remain withheld from CI logs');
  assert.match(failureGate, /exit 55/,
    'provider or transport failure must still fail release verification and trigger rollback');
});

test('production release does not repeat mutating Work plan endpoints as transport retries', () => {
  const start = workflow.indexOf('PLAN_CODE="$(curl');
  const end = workflow.indexOf('if [ "$PLAN_CODE" != "200" ]; then', start);
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(workflow.slice(start, end), /--retry-all-errors/,
    'only the non-persistent AI planning proof is eligible for transport retries');
});

test('production proof does not invoke or certify the removed Council', () => {
  assert.doesNotMatch(workflow, /COUNCIL_CODE|production-mel-council-02\.json|check-release-council-proof\.mjs|"id":"model\.council"/);
});

test('production write-capable proof calls are not retried', () => {
  for (const identifier of ['SAVE_CODE="$(curl', 'GET_CODE="$(curl']) {
    const start = workflow.indexOf(identifier);
    assert.ok(start >= 0, `expected proof call ${identifier}`);
    const curlEnd = workflow.indexOf('--write-out', start);
    assert.ok(curlEnd > start);
    assert.doesNotMatch(workflow.slice(start, curlEnd), /--retry-all-errors/,
      'D1 mutation and subsequent proof calls must not be retried');
  }
});
