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

import {matchesCloudRunner, releaseBranch} from '../src/max3/cloud-runner.js';
const live = 'b'.repeat(40);
const split = async p => p.includes('/release/') ? {object:{sha:live}} : read(p);
test('main can advance while the relay targets only the canonical release', async () => {
  const calls = [];
  const result = await wakeMax3(env, async p => {
    if (p.includes('/runs?')) {
      assert.ok(p.includes('branch='+encodeURIComponent(releaseBranch)+'&event=workflow_dispatch'));
      return {workflow_runs:[{...old,head_sha:env.GITHUB_SHA,created_at:new Date(now).toISOString()}]};
    }
    return split(p);
  }, job => calls.push(job), now);
  assert.equal(result,'requested-release');
  assert.deepEqual(calls,[{workflow:'max3-cloud.yml',ref:releaseBranch,inputs:{}}]);
});
test('release movement, stale watcher and active or recent release runs suppress dispatch',async()=>{
  let reads=0;
  await wakeMax3(env,async p=>p.includes('/release/') && ++reads>1 ? read(p) : split(p),deny,now);
  await wakeMax3(env,async p=>p.endsWith('/main') ? {object:{sha:live}} : split(p),deny,now);
  for(const item of [{status:'queued'},{...old,head_sha:live,created_at:new Date(now).toISOString()}])
    await wakeMax3(env,async p=>p.includes('/runs?')?{workflow_runs:[item]}:split(p),deny,now);
});
test('only the exact workflow/ref pair may dispatch on release, schedules stay on main',()=>{
  const repository=env.GITHUB_REPOSITORY;
  const runner=(name,event_name='workflow_dispatch')=>({repository,run_id:42,event_name,
    ref:'refs/heads/'+name,workflow_ref:repository+'/.github/workflows/max3-cloud.yml@refs/heads/'+name});
  assert.ok(matchesCloudRunner(runner('main','schedule'),repository));
  assert.ok(matchesCloudRunner(runner(releaseBranch),repository));
  for (const actor of [runner('dev'),runner(releaseBranch,'schedule'),runner('main','pull_request'),
    {...runner(releaseBranch),ref:env.GITHUB_REF},{...runner('main'),repository:'fork'},
    {...runner('main'),run_id:0}]) assert.equal(matchesCloudRunner(actor,repository),false);
});

import {cloudReady} from '../src/max3/cloud.js';
test('only the live approved revision is ready and owner STOP still wins',()=>{
  const flags={MEL_AUTONOMY_ENGINE:'MAX3_ONLY',MAX3_CLOUD_ENABLED:'true',MAX3_ASSIGNMENT_ENABLED:'false'};
  const owner={source:'owner-ui-launch-gate',reason:'owner-max-autonomy',max_autonomy:true,paused:false,
    owner_control_version:4,launch_approved_sha:live,launch_gate_digest:'c'.repeat(64),status:'MAX_AUTONOMY'};
  assert.equal(cloudReady(flags,owner,live),true);
  assert.equal(cloudReady(flags,owner,env.GITHUB_SHA),false);
  for(const stop of [{paused:true},{owner_stopped:true},{max_autonomy:false},{repair:true}])
    assert.equal(cloudReady(flags,{...owner,...stop},live),false);
});

import {createWakePoll} from '../scripts/max3-cloud-wake.mjs';
test('watcher rechecks recent runs and observes the dispatch cooldown',async()=>{
  let t=now, dispatches=0;
  const poll=createWakePoll(env,async path=>path.includes('/runs?')
    ?{workflow_runs:[{...old,created_at:'2026-12-31T11:34Z'}]}:read(path),
    ()=>{dispatches++},()=>t);
  assert.equal(await poll(),'active-or-recent');
  t+=4*60_000;
  assert.equal(await poll(),undefined);
  t+=60_000;
  assert.equal(await poll(),'requested');
  t+=29*60_000;
  assert.equal(await poll(),undefined);
  assert.equal(dispatches,1);
});
test('read errors recover but ambiguous dispatches are never replayed by the watcher',async()=>{
  let t=now,calls=0;
  const poll=createWakePoll(env,path=>{if(t===now)throw Error('offline');return read(path)},
    ()=>{calls++;throw Error('timeout')},()=>t);
  assert.equal(await poll(),'read-unavailable');
  t+=5*60_000;
  assert.equal(await poll(),'dispatch-unconfirmed');
  t+=40*60_000;
  assert.equal(await poll(),undefined);
  assert.equal(calls,1);
});
