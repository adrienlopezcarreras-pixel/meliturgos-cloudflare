import test from 'node:test';
import assert from 'node:assert/strict';
import { matchRelayAcceptance, selectRelayLogRuns } from '../../scripts/github-action-relay-reconciliation.mjs';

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

test('log source selection permits only bounded recent canonical completed relay runs', () => {
  const now=Date.parse('2026-12-03T16:00:00Z');
  const repository='owner/repo';
  const base={id:42,path:'.github/workflows/github-action-relay.yml',head_branch:'main',
    repository:{full_name:repository},head_repository:{full_name:repository},
    event:'workflow_dispatch',status:'completed',created_at:new Date(now-1000).toISOString()};
  const bad=[{path:'.github/workflows/other.yml'},{head_branch:'feature'},
    {repository:{full_name:'other/repo'}},{head_repository:{full_name:'other/repo'}},
    {event:'pull_request'},{status:'in_progress'},{created_at:new Date(now+1000).toISOString()},
    {created_at:new Date(now-86400001).toISOString()}].map((x,i)=>({...base,id:i+100,...x}));
  const runs=[...bad,base,{...base,id:43,event:'schedule'},base,{...base,id:44}];
  assert.deepEqual(selectRelayLogRuns(runs,{repository,currentRunId:44,now}),[43,42]);
  assert.deepEqual(selectRelayLogRuns(runs,{repository,currentRunId:44,now,limit:1}),[43]);
  assert.deepEqual(selectRelayLogRuns(runs,{repository,currentRunId:44,now,limit:0}),[]);
  assert.equal(selectRelayLogRuns(Array.from({length:20},(_,i)=>({...base,id:i+1})),{repository,now,limit:100}).length,8);
});
