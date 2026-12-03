import test from 'node:test';
import assert from 'node:assert/strict';
import { matchRelayAcceptance } from '../../scripts/github-action-relay-reconciliation.mjs';

const candidate = {id:'gh-relay-test',workflow:'test.yml',ref:'main',claimed_at:1000};
const context = {repository:'owner/repo',relayRunId:42,now:3000};
const proof = {job_id:candidate.id,workflow:candidate.workflow,ref:candidate.ref,
  repository:context.repository,relay_run_id:42,http_status:204,dispatched_at:new Date(2000).toISOString()};
const line = (overrides={}) => 'GITHUB_RELAY_ACCEPTANCE_EVIDENCE '+JSON.stringify({...proof,...overrides});

test('one exact acceptance proof matches a stale claim', () => {
  const receipt = matchRelayAcceptance(candidate,'2026-12-03T15:00:00.123Z '+line(),context);
  assert.equal(receipt.accepted,true);
  assert.equal(receipt.relay_run_id,42);
  assert.equal(receipt.recovered_from,'relay-job-log');
});

test('acceptance matcher refuses mismatches, duplicates and malformed evidence', () => {
  for (const override of [{job_id:'other'},{repository:'other/repo'},{relay_run_id:43},
    {workflow:'other.yml'},{ref:'other'},{http_status:503},{dispatched_at:'invalid'},
    {dispatched_at:new Date(999).toISOString()},{dispatched_at:new Date(3001).toISOString()}]) {
    assert.equal(matchRelayAcceptance(candidate,line(override),context),null);
  }
  for (const logs of ['',line()+'\n'+line(),'untrusted prefix '+line(),
    'GITHUB_RELAY_ACCEPTANCE_EVIDENCE {bad',line()+'\n'+line({ref:'other'}), 'x'.repeat(2000001)]) {
    assert.equal(matchRelayAcceptance(candidate,logs,context),null);
  }
});
