import test from 'node:test';
import assert from 'node:assert/strict';
import { wakeMax3 } from '../scripts/max3-cloud-wake.mjs';

const env = { GITHUB_REPOSITORY: 'adrienlopezcarreras-pixel/meliturgos-cloudflare',
  GITHUB_REF: 'refs/heads/main', GITHUB_SHA: 'a'.repeat(40), GITHUB_EVENT_NAME: 'schedule' };
const now = Date.parse('2026-12-31T12:00Z');
const old = { created_at: '2026-12-31T11:00Z', status: 'completed' };
const read = async path => path.includes('/git/ref/') ?
  {object:{sha:env.GITHUB_SHA}} : {workflow_runs:[old]};
const deny = () => assert.fail('unexpected request');
test('only aligned production watchers wake main once', async () => {
  const sent = [];
  assert.equal(await wakeMax3(env, read, job => sent.push(job), now), 'requested');
  assert.deepEqual(sent, [{workflow:'max3-cloud.yml',ref:'main',inputs:{}}]);
  for (const change of [{GITHUB_REF:'refs/heads/dev'}, {GITHUB_EVENT_NAME:'pull_request'},
    {GITHUB_REPOSITORY:'other/fork'}])
    assert.equal(await wakeMax3({...env,...change}, deny, deny), 'excluded');
  assert.equal(await wakeMax3(env, async p => p.includes('/release/') ? {} : read(p), deny), 'unaligned');
});
test('recent, active or unreadable runs suppress dispatch for both events', async () => {
  for (const event of ['schedule','workflow_dispatch'])
    for (const data of [{}, {workflow_runs:[{...old,status:'queued'}]},
      {workflow_runs:[{...old,created_at:'2026-12-31T11:55Z'}]}])
      await wakeMax3(env, async p => p.includes('event='+event+'&') ? data : read(p), deny, now);
});
test('no retry on an ambiguous dispatch', async () => {
  let calls = 0;
  await assert.rejects(wakeMax3(env, read, () => { calls++; throw Error('timeout'); }, now), /timeout/);
  assert.equal(calls, 1);
});
