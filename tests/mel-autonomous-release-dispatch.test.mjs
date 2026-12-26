import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { pathMatches } from '../scripts/ci/linux-contracts-plan.mjs';
import { readReleaseIgnorePatterns } from '../scripts/ci/candidate-sync-coalescence.mjs';
const releaseIgnorePatterns=()=>readReleaseIgnorePatterns(readFileSync(new URL('../scripts/ci/main-release-path-policy.json',import.meta.url),'utf8'));
import { assertNoActiveDeploy, requestAutonomousRelease, RELEASE_BRANCH } from '../scripts/mel-autonomous-release-dispatch.mjs';

const MAIN_SHA = 'a'.repeat(40);
const OLD_SHA = 'b'.repeat(40);

test('retirement checkout defers autonomous release before token access or network calls', () => {
  const result = spawnSync(process.execPath, ['scripts/mel-autonomous-release-dispatch.mjs'], {
    encoding: 'utf8',
    env: { ...process.env, GH_TOKEN: '', GITHUB_TOKEN: '', GITHUB_STEP_SUMMARY: '' },
  });
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /OWNER_DEPLOY_APPROVAL_REQUIRED/);
  assert.doesNotMatch(result.stdout, /DISPATCHED/);
});

test('MEL automation fast-forwards the release pointer then preserves owner-disabled MAX after production proofs', async () => {
  for (const fullR2Backup of [false,true]) {
  const operations = [];
  let releaseSha = OLD_SHA;
  const fakeFetch = async (url, request) => {
    const path = new URL(url).pathname;
    operations.push({ path, method: request.method, body: request.body && JSON.parse(request.body) });
    if (path.endsWith('/branches/main')) return { ok: true, status: 200, json: async () => ({ commit: { sha: MAIN_SHA } }) };
    if (path.endsWith('/branches/' + RELEASE_BRANCH)) return { ok: true, status: 200, json: async () => ({ commit: { sha: releaseSha } }) };
    if (path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs')) return { ok: true, status: 200, json: async () => ({ workflow_runs: [] }) };
    if (path.endsWith('/git/refs/heads/' + RELEASE_BRANCH)) {
      releaseSha = JSON.parse(request.body).sha;
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (path.endsWith('/dispatches')) return { ok: true, status: 204, json: async () => null };
    throw new Error('Unexpected endpoint: ' + path);
  };
  const result = await requestAutonomousRelease({ token: 'TEST_ONLY', fetchImpl: fakeFetch, fullR2Backup, expectedMainSha:fullR2Backup?MAIN_SHA:'' });
  assert.equal(result.main_sha, MAIN_SHA);
  const patch = operations.find(x => x.method === 'PATCH');
  assert.deepEqual(patch.body, { sha: MAIN_SHA, force: false });
  const dispatch = operations.find(x => x.path.endsWith('/dispatches'));
  assert.equal(dispatch.body.inputs.expected_sha, MAIN_SHA);
  assert.equal(dispatch.body.inputs.approval, 'AUTONOMOUS_POLICY');
  assert.equal(dispatch.body.inputs.autonomous_release, 'true');
  assert.equal(dispatch.body.inputs.owner_max_autorelease, 'false', 'owner-disabled MAX must not be reactivated by a release');
  assert.ok(operations.filter(x => x.path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs')).length === 2);
  assert.ok(!operations.some(x => x.path.includes('branches/release%2F')), 'run preflight must not filter away main-ref dispatches');
  assert.equal(dispatch.body.inputs.full_r2_backup, fullR2Backup ? 'true' : undefined);
  }
});

test('candidate promotion pin refuses an advanced or malformed main before any release write', async()=>{
  const wrapper=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
  assert.match(wrapper,/expected_main_sha:\s+description:/);
  assert.match(wrapper,/MEL_EXPECTED_MAIN_SHA:.*inputs.expected_main_sha/);
  const calls=[];
  const fetchImpl=async(url,request)=>{
    calls.push({path:new URL(url).pathname,method:request.method});
    assert.ok(url.endsWith('/branches/main'));
    return {ok:true,status:200,json:async()=>({commit:{sha:MAIN_SHA}})};
  };
  await assert.rejects(requestAutonomousRelease({token:'TEST_ONLY',fetchImpl,expectedMainSha:OLD_SHA}),/EXPECTED_MAIN_SHA_MISMATCH/);
  assert.equal(calls.length,1);
  assert.equal(calls[0].method,'GET');
  for(const value of ['main',' ',null,42]){
    await assert.rejects(requestAutonomousRelease({token:'TEST_ONLY',fetchImpl,expectedMainSha:value}),/EXPECTED_MAIN_SHA_INVALID/);
  }
  assert.equal(calls.length,1,'malformed pin never reaches GitHub');
});

test('MEL automation refuses to overlap active deployment', () => {
  assert.throws(() => assertNoActiveDeploy([{ name: 'deploy-cloudflare-release', status: 'in_progress' }]), /PRODUCTION_DEPLOY_ALREADY_ACTIVE/);
  assert.throws(() => assertNoActiveDeploy(null), /RELEASE_RUN_LIST_MISSING/);
  assert.doesNotThrow(() => assertNoActiveDeploy([{ name: 'deploy-cloudflare-release', status: 'completed' }]));
});

test('queued older releases defer promotion without cancelling or replacing another run', async () => {
  for (const status of ['pending', 'queued', 'waiting']) {
    const calls = [];
    const fetchImpl = async (url, request) => {
      const path = new URL(url).pathname;
      calls.push(request.method + ' ' + path);
      if (path.endsWith('/branches/main'))
        return { ok:true, status:200, json:async()=>({protected:true,commit:{sha:MAIN_SHA}}) };
      if (path.endsWith('/branches/' + RELEASE_BRANCH))
        return { ok:true, status:200, json:async()=>({protected:true,commit:{sha:OLD_SHA}}) };
      if (path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
        return { ok:true, status:200, json:async()=>({workflow_runs:[
          {id:101,name:'deploy-cloudflare-release',head_branch:RELEASE_BRANCH,head_sha:OLD_SHA,status},
          {id:102,name:'deploy-cloudflare-release',head_branch:RELEASE_BRANCH,head_sha:MAIN_SHA,status:'completed',conclusion:'failure'},
        ]}) };
      throw Error('UNEXPECTED_MUTATION:' + request.method + ':' + path);
    };
    const result = await requestAutonomousRelease({
      token:'TEST_ONLY', fetchImpl, requireProtectedRefs:true,
    });
    assert.equal(result.accepted, false);
    assert.equal(result.reason, 'PRODUCTION_DEPLOY_ALREADY_ACTIVE');
    assert.equal(result.blocking_run_id, 101);
    assert.equal(result.blocking_run_status, status);
    assert.ok(calls.length > 0 && calls.every(call=>call.startsWith('GET ')));
    assert.ok(!calls.some(call=>call.includes('/cancel') || call.includes('/dispatches')));
  }
});

test('an already running production release defers main-push promotion without a false-red run or mutations', async () => {
  for (const status of ['queued', 'in_progress', 'waiting']) {
    const operations = [];
    const fetchImpl = async (url, options) => {
      const path = new URL(url).pathname;
      operations.push(options.method + ' ' + path);
      if (path.endsWith('/branches/main')) {
        return { ok: true, status: 200, json: async () => ({ protected: true, commit: { sha: MAIN_SHA } }) };
      }
      if (path.endsWith('/branches/' + RELEASE_BRANCH)) {
        return { ok: true, status: 200, json: async () => ({ protected: true, commit: { sha: OLD_SHA } }) };
      }
      if (path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs')) {
        return { ok: true, status: 200, json: async () => ({
          workflow_runs: [{ name: 'deploy-cloudflare-release', head_sha: OLD_SHA, status }],
        }) };
      }
      throw new Error('MUTATION_DURING_ACTIVE_RELEASE:' + path);
    };
    const result = await requestAutonomousRelease({
      token: 'TEST_ONLY', fetchImpl, requireProtectedRefs: true,
    });
    assert.deepEqual(result, {
      accepted: false, reason: 'PRODUCTION_DEPLOY_ALREADY_ACTIVE',
      main_sha: MAIN_SHA, release_branch: RELEASE_BRANCH,
      blocking_run_id: null, blocking_run_sha: OLD_SHA, blocking_run_status: status,
    });
    assert.ok(operations.every(op => op.startsWith('GET ')), 'no ref update or dispatch while running');
  }
});

test('missing production run list still fails closed instead of being treated as a harmless deferral', async () => {
  const fetchImpl = async (url, options) => {
    const path = new URL(url).pathname;
    if (path.endsWith('/branches/main')) {
      return { ok: true, status: 200, json: async () => ({ protected: true, commit: { sha: MAIN_SHA } }) };
    }
    if (path.endsWith('/branches/' + RELEASE_BRANCH)) {
      return { ok: true, status: 200, json: async () => ({ protected: true, commit: { sha: OLD_SHA } }) };
    }
    if (path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs')) {
      return { ok: true, status: 200, json: async () => ({}) };
    }
    throw new Error('UNEXPECTED:' + options.method + ':' + path);
  };
  await assert.rejects(
    () => requestAutonomousRelease({ token: 'TEST_ONLY', fetchImpl, requireProtectedRefs: true }),
    /RELEASE_RUN_LIST_MISSING/,
  );
});

test('MEL automation refuses missing token and wrong repository', async () => {
  await assert.rejects(() => requestAutonomousRelease({ token: '' }), /GH_TOKEN_REQUIRED/);
  await assert.rejects(() => requestAutonomousRelease({ token: 'TEST', repo: 'other/repo' }), /UNEXPECTED_RELEASE_REPOSITORY/);
});

test('MEL autonomous workflow has narrow scoped token and no hardware/MAX side effects', () => {
  const yaml = readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml', import.meta.url), 'utf8');
  assert.ok(yaml.startsWith('name: mel-autonomous-production-release'));
  assert.ok(yaml.includes('  contents: write'));
  assert.ok(yaml.includes('  actions: write'));
  assert.ok(yaml.includes("github.actor == 'adrienlopezcarreras-pixel'"));
  assert.ok(yaml.includes('node scripts/mel-autonomous-release-dispatch.mjs'));
  assert.ok(!yaml.includes('wrangler deploy'));
  assert.ok(!yaml.includes('owner_max_autorelease: true'));
});

test('successful releases do not recursively re-dispatch when main is already current', async () => {
  const touched = [];
  const fakeFetch = async (url, req) => {
    const path = new URL(url).pathname;
    touched.push(req.method + ' ' + path);
    if (path.endsWith('/branches/main') || path.endsWith('/branches/' + RELEASE_BRANCH))
      return { ok: true, status: 200, json: async () => ({ commit: { sha: MAIN_SHA } }) };
    if (path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return { ok: true, status: 200, json: async () => ({ workflow_runs: [{ name: 'deploy-cloudflare-release', head_sha: MAIN_SHA, status: 'completed', conclusion: 'success' }] }) };
    throw new Error('Unexpected production mutation: ' + path);
  };
  const result = await requestAutonomousRelease({ token: 'TEST_ONLY', fetchImpl: fakeFetch });
  assert.equal(result.accepted, false);
  assert.equal(result.reason, 'ALREADY_CURRENT');
  assert.ok(touched.every(line => line.startsWith('GET ')));
});

test('production releases are batched across hourly and main push triggers', () => {
  const yaml = readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml', import.meta.url), 'utf8');
  const on = yaml.slice(yaml.indexOf('\non:\n'), yaml.indexOf('\npermissions:'));
  assert.ok(on.includes('  workflow_dispatch:'));
  assert.match(on, /- cron: '\d{1,2} \* \* \* \*'/, 'at most one scheduled release per hour');
  // A merge is delivered as a main push; do not launch a second release on close.
  assert.doesNotMatch(on, /^  pull_request:/m);
  assert.doesNotMatch(on, /^  push:/m);
  assert.match(on, /^  workflow_call:/m);
  assert.ok(yaml.includes("MEL_RELEASE_BATCH_WINDOW_MS: ${{ (github.event_name != 'workflow_dispatch' || inputs.reconcile_only == true) && '3600000' || '0' }}"));
  assert.ok(on.includes('  workflow_run:'), 'a completed deployment must check whether main advanced during its run');
  assert.ok(on.includes('workflows: [deploy-cloudflare-release]'));
  assert.ok(on.includes('types: [completed]'));
  assert.ok(yaml.includes("MEL_CATCHUP_COMPLETED_SHA: ${{ github.event_name == 'workflow_run' && github.event.workflow_run.head_sha || '' }}"));
  assert.ok(!on.includes('*/15'), 'no 15-minute release polling');
  assert.ok(yaml.includes("github.ref == 'refs/heads/main'"));
  assert.ok(yaml.includes("MEL_REQUIRE_PROTECTED_REFS: ${{ (github.event_name == 'push' || github.event_name == 'schedule' || github.event_name == 'workflow_run' || inputs.reconcile_only == true || inputs.expected_main_sha) && 'true' || 'false' }}"));
});

test('hourly promotion uses protected refs and deduplicates failed exact SHAs', () => {
  const yaml = readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml', import.meta.url), 'utf8');
  assert.ok(yaml.includes("  schedule:\n    - cron: '7 * * * *'"));
  assert.ok(yaml.includes("github.event_name == 'schedule' && github.ref == 'refs/heads/main'"));
  assert.ok(yaml.includes("MEL_SKIP_ALREADY_ATTEMPTED_SHA: ${{ (github.event_name == 'schedule' || github.event_name == 'workflow_run' || inputs.reconcile_only == true) && 'true' || 'false' }}"));
  assert.ok(yaml.includes("MEL_REQUIRE_PROTECTED_REFS: ${{ (github.event_name == 'push' || github.event_name == 'schedule' || github.event_name == 'workflow_run' || inputs.reconcile_only == true || inputs.expected_main_sha) && 'true' || 'false' }}"));
  assert.ok(!yaml.includes('owner_max_autorelease: true'));
});

test('scheduled reconciliation never retries the identical failed main SHA', async () => {
  const calls=[];
  const fakeFetch=async(url,req)=>{
    const path=new URL(url).pathname;
    calls.push(req.method + ' ' + path);
    if(path.endsWith('/branches/main')||path.endsWith('/branches/'+RELEASE_BRANCH))
      return {ok:true,status:200,json:async()=>({protected:true,commit:{sha:MAIN_SHA}})};
    if(path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return {ok:true,status:200,json:async()=>({workflow_runs:[{
        name:'deploy-cloudflare-release',head_sha:MAIN_SHA,status:'completed',conclusion:'failure',
      }]})};
    throw Error('UNSAFE_RETRY:'+path);
  };
  const result=await requestAutonomousRelease({
    token:'TEST_ONLY',fetchImpl:fakeFetch,requireProtectedRefs:true,skipPreviouslyCompletedSha:true,
  });
  assert.deepEqual({accepted:result.accepted,reason:result.reason},{accepted:false,reason:'LATEST_MAIN_ALREADY_ATTEMPTED'});
  assert.ok(calls.every(line=>line.startsWith('GET ')));
});

test('scheduled reconciliation catches up exactly once after older failed release', async () => {
  const calls=[];
  let releaseSha=OLD_SHA;
  const fakeFetch=async(url,req)=>{
    const path=new URL(url).pathname;
    calls.push(req.method+' '+path);
    if(path.endsWith('/branches/main'))
      return {ok:true,status:200,json:async()=>({protected:true,commit:{sha:MAIN_SHA}})};
    if(path.endsWith('/branches/'+RELEASE_BRANCH))
      return {ok:true,status:200,json:async()=>({protected:true,commit:{sha:releaseSha}})};
    if(path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return {ok:true,status:200,json:async()=>({workflow_runs:[{
        name:'deploy-cloudflare-release',head_sha:OLD_SHA,status:'completed',conclusion:'failure',
      }]})};
    if(path.endsWith('/git/refs/heads/'+RELEASE_BRANCH)){
      releaseSha=JSON.parse(req.body).sha;
      return {ok:true,status:200,json:async()=>({})};
    }
    if(path.endsWith('/dispatches'))return {ok:true,status:204,json:async()=>null};
    throw Error('UNEXPECTED:'+path);
  };
  const result=await requestAutonomousRelease({
    token:'TEST_ONLY',fetchImpl:fakeFetch,requireProtectedRefs:true,skipPreviouslyCompletedSha:true,
  });
  assert.equal(result.accepted,true);
  assert.equal(calls.filter(s=>s.startsWith('POST ')).length,1);
  assert.equal(calls.filter(s=>s.startsWith('PATCH ')).length,1);
});

test('unprotected main or release refuses unattended promotion before any mutation', async () => {
  for (const pair of [[false, true], [true, false], [false, false]]) {
    const requests = [];
    const fetchImpl = async (url, options) => {
      const path = new URL(url).pathname;
      requests.push({ path, method: options.method });
      if (path.endsWith('/branches/main'))
        return { ok: true, status: 200, json: async () => ({ protected: pair[0], commit: { sha: MAIN_SHA } }) };
      if (path.endsWith('/branches/' + RELEASE_BRANCH))
        return { ok: true, status: 200, json: async () => ({ protected: pair[1], commit: { sha: OLD_SHA } }) };
      throw new Error('MUTATION_ATTEMPTED_WITH_UNPROTECTED_BRANCH');
    };
    await assert.rejects(
      () => requestAutonomousRelease({ token: 'TEST_ONLY', fetchImpl, requireProtectedRefs: true }),
      /PROTECTED_MAIN_AND_RELEASE_BRANCHES_REQUIRED/,
    );
    assert.ok(requests.every(x => x.method === 'GET'));
  }
});

test('both protected refs continue through existing exact-SHA and concurrency gates', async () => {
  let reads = 0;
  const fetchImpl = async (url, options) => {
    const path = new URL(url).pathname;
    reads += 1;
    if (path.endsWith('/branches/main'))
      return { ok: true, status: 200, json: async () => ({ protected: true, commit: { sha: MAIN_SHA } }) };
    if (path.endsWith('/branches/' + RELEASE_BRANCH))
      return { ok: true, status: 200, json: async () => ({ protected: true, commit: { sha: MAIN_SHA } }) };
    if (path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return { ok: true, status: 200, json: async () => ({ workflow_runs: [{ name: 'deploy-cloudflare-release', head_sha: MAIN_SHA, status: 'completed', conclusion: 'success' }] }) };
    throw new Error('UNEXPECTED_PRODUCTION_MUTATION:' + path);
  };
  const result = await requestAutonomousRelease({ token: 'TEST_ONLY', fetchImpl, requireProtectedRefs: true });
  assert.equal(result.reason, 'ALREADY_CURRENT');
  assert.equal(result.accepted, false);
  assert.equal(reads, 3);
});

test('already-moved release pointer without successful production proof must still dispatch', async () => {
  const calls=[];
  const fakeFetch=async(url,request)=>{
    const path=new URL(url).pathname;
    calls.push({path,method:request.method});
    if(path.endsWith('/branches/main')||path.endsWith('/branches/'+RELEASE_BRANCH))
      return {ok:true,status:200,json:async()=>({protected:true,commit:{sha:MAIN_SHA}})};
    if(path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return {ok:true,status:200,json:async()=>({workflow_runs:[{name:'deploy-cloudflare-release',head_sha:OLD_SHA,status:'completed',conclusion:'success'}]})};
    if(path.endsWith('/dispatches'))return {ok:true,status:204,json:async()=>null};
    throw Error('UNEXPECTED:'+path);
  };
  const result=await requestAutonomousRelease({token:'TEST_ONLY',fetchImpl:fakeFetch,requireProtectedRefs:true});
  assert.equal(result.accepted,true);
  assert.ok(calls.some(x=>x.path.endsWith('/dispatches')&&x.method==='POST'));
  assert.ok(!calls.some(x=>x.method==='PATCH'));
});

test('release pointer confirmation tolerates stale branch reads but never bypasses exact SHA',async()=>{
  let releaseSha=OLD_SHA,staleRemaining=2,waits=0,dispatches=0;
  const fakeFetch=async(url,request)=>{
    const path=new URL(url).pathname;
    if(path.endsWith('/branches/main'))return {ok:true,status:200,json:async()=>({commit:{sha:MAIN_SHA}})};
    if(path.endsWith('/branches/'+RELEASE_BRANCH)){
      const visibleSha=releaseSha===MAIN_SHA&&staleRemaining-->0?OLD_SHA:releaseSha;
      return {ok:true,status:200,json:async()=>({commit:{sha:visibleSha}})};
    }
    if(path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return {ok:true,status:200,json:async()=>({workflow_runs:[]})};
    if(path.endsWith('/git/refs/heads/'+RELEASE_BRANCH)){
      releaseSha=JSON.parse(request.body).sha;
      return {ok:true,status:200,json:async()=>({})};
    }
    if(path.endsWith('/dispatches')){dispatches++;return {ok:true,status:204,json:async()=>null};}
    throw Error('UNEXPECTED:'+path);
  };
  const result=await requestAutonomousRelease({token:'TEST_ONLY',fetchImpl:fakeFetch,sleepImpl:async()=>{waits++;}});
  assert.equal(result.accepted,true);
  assert.equal(dispatches,1);
  assert.equal(waits,2);
});

test('release pointer mismatch after retries refuses any deployment',async()=>{
  let dispatched=false;
  const fakeFetch=async(url,request)=>{
    const path=new URL(url).pathname;
    if(path.endsWith('/branches/main'))return {ok:true,status:200,json:async()=>({commit:{sha:MAIN_SHA}})};
    if(path.endsWith('/branches/'+RELEASE_BRANCH))return {ok:true,status:200,json:async()=>({commit:{sha:OLD_SHA}})};
    if(path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return {ok:true,status:200,json:async()=>({workflow_runs:[]})};
    if(path.endsWith('/git/refs/heads/'+RELEASE_BRANCH))return {ok:true,status:200,json:async()=>({})};
    if(path.endsWith('/dispatches')){dispatched=true;return {ok:true,status:204,json:async()=>null};}
    throw Error('UNEXPECTED:'+path);
  };
  await assert.rejects(()=>requestAutonomousRelease({token:'TEST_ONLY',fetchImpl:fakeFetch,sleepImpl:async()=>{}}),/RELEASE_POINTER_NOT_VERIFIED/);
  assert.equal(dispatched,false);
});

test('catch-up does not dispatch if main has not advanced since the completed release', async () => {
  const calls=[];
  const fakeFetch=async (url,options) => {
    calls.push({url,method:options.method});
    if(new URL(url).pathname.endsWith('/branches/main'))
      return {ok:true,status:200,json:async()=>({commit:{sha:MAIN_SHA}})};
    throw new Error('NO_FURTHER_API_CALLS_EXPECTED');
  };
  const result=await requestAutonomousRelease({
    token:'TEST_ONLY',fetchImpl:fakeFetch,completedReleaseSha:MAIN_SHA,
  });
  assert.equal(result.accepted,false);
  assert.equal(result.reason,'NO_NEW_MAIN_SINCE_COMPLETED_RELEASE');
  assert.equal(calls.length,1);
  assert.ok(calls.every(c=>c.method==='GET'));
});

test('catch-up after older completed release promotes only when a newer main has not already been attempted', async () => {
  const operations=[];
  let releaseSha=OLD_SHA;
  const fakeFetch=async(url,request)=>{
    const path=new URL(url).pathname;
    operations.push({path,method:request.method});
    if(path.endsWith('/branches/main'))
      return {ok:true,status:200,json:async()=>({commit:{sha:MAIN_SHA}})};
    if(path.endsWith('/branches/'+RELEASE_BRANCH))
      return {ok:true,status:200,json:async()=>({commit:{sha:releaseSha}})};
    if(path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return {ok:true,status:200,json:async()=>({workflow_runs:[{
        name:'deploy-cloudflare-release',head_sha:OLD_SHA,status:'completed',conclusion:'failure',
      }]})};
    if(path.endsWith('/git/refs/heads/'+RELEASE_BRANCH)){
      releaseSha=JSON.parse(request.body).sha;
      return {ok:true,status:200,json:async()=>({})};
    }
    if(path.endsWith('/dispatches'))return {ok:true,status:204,json:async()=>null};
    throw new Error('UNEXPECTED:'+path);
  };
  const result=await requestAutonomousRelease({
    token:'TEST_ONLY',fetchImpl:fakeFetch,completedReleaseSha:OLD_SHA,
  });
  assert.equal(result.accepted,true);
  assert.equal(result.main_sha,MAIN_SHA);
  assert.equal(operations.filter(x=>x.method==='POST').length,1);
});

test('catch-up never retries a previously completed latest main SHA after failure', async () => {
  const calls=[];
  const fakeFetch=async(url,req)=>{
    const path=new URL(url).pathname;
    calls.push(req.method);
    if(path.endsWith('/branches/main')||path.endsWith('/branches/'+RELEASE_BRANCH))
      return {ok:true,status:200,json:async()=>({commit:{sha:MAIN_SHA}})};
    if(path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return {ok:true,status:200,json:async()=>({workflow_runs:[{
        name:'deploy-cloudflare-release',head_sha:MAIN_SHA,status:'completed',conclusion:'failure',
      }]})};
    throw new Error('RETRY_MUTATION_FORBIDDEN:'+path);
  };
  const result=await requestAutonomousRelease({
    token:'TEST_ONLY',fetchImpl:fakeFetch,completedReleaseSha:OLD_SHA,
  });
  assert.equal(result.accepted,false);
  assert.equal(result.reason,'LATEST_MAIN_ALREADY_ATTEMPTED');
  assert.ok(calls.every(method=>method==='GET'));
});

test('catch-up validates the source workflow SHA fail closed',async()=>{
  await assert.rejects(
    ()=>requestAutonomousRelease({token:'TEST_ONLY',completedReleaseSha:'not-a-sha',
      fetchImpl:async()=>({ok:true,status:200,json:async()=>({commit:{sha:MAIN_SHA}})})}),
    /COMPLETED_RELEASE_SHA_INVALID/
  );
});

test('autonomous release refuses to dispatch if main changes during promotion', async () => {
  let mainReads = 0;
  let releaseSha = OLD_SHA;
  const calls = [];
  const fakeFetch = async (url, request) => {
    const path = new URL(url).pathname;
    calls.push(request.method + ' ' + path);
    if (path.endsWith('/branches/main')) {
      mainReads += 1;
      return { ok: true, status: 200, json: async () => ({
        commit: { sha: mainReads === 1 ? MAIN_SHA : 'c'.repeat(40) },
      }) };
    }
    if (path.endsWith('/branches/' + RELEASE_BRANCH))
      return { ok: true, status: 200, json: async () => ({ commit: { sha: releaseSha } }) };
    if (path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return { ok: true, status: 200, json: async () => ({ workflow_runs: [] }) };
    if (path.endsWith('/git/refs/heads/' + RELEASE_BRANCH)) {
      releaseSha = JSON.parse(request.body).sha;
      return { ok: true, status: 200, json: async () => ({}) };
    }
    if (path.endsWith('/dispatches'))
      throw new Error('STALE_RELEASE_DISPATCH_FORBIDDEN');
    throw new Error('Unexpected endpoint: ' + path);
  };
  await assert.rejects(
    () => requestAutonomousRelease({ token: 'TEST_ONLY', fetchImpl: fakeFetch }),
    /CANONICAL_MAIN_CHANGED_BEFORE_DISPATCH/,
  );
  assert.equal(mainReads, 2);
  assert.ok(!calls.some(call => call.startsWith('POST ')));
});

test('release guard rejects uppercase active workflow state from provider', () => {
  assert.throws(() => assertNoActiveDeploy([{ name: 'deploy-cloudflare-release', status: 'IN_PROGRESS' }]), /PRODUCTION_DEPLOY_ALREADY_ACTIVE/);
  assert.throws(() => assertNoActiveDeploy([{ name: 'deploy-cloudflare-release', status: 'QUEUED' }]), /PRODUCTION_DEPLOY_ALREADY_ACTIVE/);
});

test('unknown or empty release statuses fail closed before a concurrent deployment', () => {
  for (const status of ['startup', '', null, 'UNKNOWN']) {
    assert.throws(() => assertNoActiveDeploy([{ name: 'deploy-cloudflare-release', status }]), /PRODUCTION_DEPLOY_ALREADY_ACTIVE/);
  }
  assert.doesNotThrow(() => assertNoActiveDeploy([{ name: 'deploy-cloudflare-release', status: 'completed', conclusion: 'failure' }]));
});


test('workflow-scoped run guard blocks renamed active releases and deduplicates renamed successful runs', async () => {
  assert.throws(() => assertNoActiveDeploy([{ name: 'Renamed production release', status: 'in_progress' }]), /PRODUCTION_DEPLOY_ALREADY_ACTIVE/);
  const calls=[];
  const fakeFetch=async(url,req)=>{
    const path=new URL(url).pathname;
    calls.push(req.method+' '+path);
    if(path.endsWith('/branches/main')||path.endsWith('/branches/'+RELEASE_BRANCH))
      return {ok:true,status:200,json:async()=>({protected:true,commit:{sha:MAIN_SHA}})};
    if(path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return {ok:true,status:200,json:async()=>({workflow_runs:[{name:'Renamed production release',head_sha:MAIN_SHA,status:'completed',conclusion:'success'}]})};
    throw Error('UNEXPECTED_MUTATION:'+path);
  };
  const result=await requestAutonomousRelease({token:'TEST_ONLY',fetchImpl:fakeFetch,requireProtectedRefs:true});
  assert.equal(result.reason,'ALREADY_CURRENT');
  assert.ok(calls.every(x=>x.startsWith('GET ')));
});

test('a push-triggered release waits for the one-hour batch window', async () => {
  const now=Date.parse('2026-10-24T08:00:00Z');
  const runsAt=createdAt=>async(url,req)=>{
    const path=new URL(url).pathname;
    if(req.method!=='GET') throw Error('NO_WRITE_EXPECTED:'+path);
    if(path.endsWith('/branches/main')) return {ok:true,status:200,json:async()=>({protected:true,commit:{sha:MAIN_SHA}})};
    if(path.endsWith('/branches/'+RELEASE_BRANCH)) return {ok:true,status:200,json:async()=>({protected:true,commit:{sha:OLD_SHA}})};
    if(path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return {ok:true,status:200,json:async()=>({workflow_runs:[{head_sha:OLD_SHA,status:'completed',conclusion:'success',created_at:createdAt}]})};
    throw Error('UNEXPECTED:'+path);
  };
  const recent=await requestAutonomousRelease({token:'TEST_ONLY',fetchImpl:runsAt('2026-10-24T07:30:00Z'),requireProtectedRefs:true,batchWindowMs:3600000,now});
  assert.deepEqual({accepted:recent.accepted,reason:recent.reason},{accepted:false,reason:'RELEASE_BATCH_WINDOW'});
  for (const bad of [undefined, '', 'not-a-date']) {
    await assert.rejects(() => requestAutonomousRelease({token:'TEST_ONLY',fetchImpl:runsAt(bad),requireProtectedRefs:true,batchWindowMs:3600000,now}), /RELEASE_HISTORY_TIMESTAMP_INVALID/);
  }
});

test('release dispatch refuses an independently moved release pointer', async () => {
  let pointerReads = 0;
  const operations = [];
  const fakeFetch = async (url, request) => {
    const path = new URL(url).pathname;
    operations.push(request.method + ' ' + path);
    if (path.endsWith('/branches/main')) return {ok:true,status:200,json:async()=>({commit:{sha:MAIN_SHA}})};
    if (path.endsWith('/branches/' + RELEASE_BRANCH)) {
      pointerReads++;
      return {ok:true,status:200,json:async()=>({commit:{sha:pointerReads >= 2 ? OLD_SHA : MAIN_SHA}})};
    }
    if (path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))
      return {ok:true,status:200,json:async()=>({workflow_runs:[]})};
    throw new Error('UNEXPECTED_MUTATION:'+request.method+':'+path);
  };
  await assert.rejects(() => requestAutonomousRelease({token:'TEST_ONLY',fetchImpl:fakeFetch}), /RELEASE_POINTER_CHANGED_BEFORE_DISPATCH/);
  assert.ok(!operations.some(line => line.includes('/dispatches')));
});

test('production completion catch-up uses SHA-aware deduplication and an exact upstream workflow', () => {
  const yaml = readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
  assert.match(yaml,/workflows: \[deploy-cloudflare-release\]/);
  assert.match(yaml,/types: \[completed\]/);
  assert.match(yaml,/github\.event\.workflow_run\.status == 'completed'/);
  assert.match(yaml,/MEL_SKIP_ALREADY_ATTEMPTED_SHA:.*workflow_run/);
  assert.match(yaml,/MEL_REQUIRE_PROTECTED_REFS:.*workflow_run/);
});

test('MEL promotion retains an explicit dispatch when its token suppresses push events', () => {
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml', import.meta.url),'utf8');
 const promotion=readFileSync(new URL('../.github/workflows/mel-candidate-promotion.yml', import.meta.url),'utf8');
 assert.doesNotMatch(yaml,/^  pull_request:/m);
 assert.ok(promotion.includes('/actions/workflows/mel-autonomous-production-release.yml/dispatches'));
 assert.ok(promotion.includes('dispatch_release'));
 assert.ok(yaml.includes('MEL_REQUIRE_PROTECTED_REFS:'));
 assert.match(yaml,/^  schedule:/m);
});

test('scheduled production catch-up is not blocked by scheduler actor identity', () => {
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml', import.meta.url),'utf8');
 assert.ok(yaml.includes("github.event_name == 'schedule' || (github.event_name == 'workflow_run' && github.event.workflow_run.head_repository.full_name == github.repository)"));
 assert.ok(yaml.includes("github.actor == 'adrienlopezcarreras-pixel'"));
 assert.ok(yaml.includes("github.event.workflow_run.path == '.github/workflows/deploy-cloudflare-release.yml'"));
 assert.ok(yaml.includes("MEL_REQUIRE_PROTECTED_REFS:"));
 assert.ok(yaml.includes("github.event_name == 'schedule' && github.ref == 'refs/heads/main'"));
});

test('production completion catch-up supports dispatched and release-branch push deployments', () => {
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 assert.ok(yaml.includes("github.event.workflow_run.path == '.github/workflows/deploy-cloudflare-release.yml'"));
 assert.ok(yaml.includes("github.event.workflow_run.status == 'completed'"));
 assert.ok(!yaml.includes("github.event.workflow_run.event == 'workflow_dispatch'"));
 assert.ok(yaml.includes("MEL_CATCHUP_COMPLETED_SHA:"));
});

test('CI-only pushes avoid redundant immediate release requests without disabling reconciliation',()=>{
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 const events=yaml.slice(yaml.indexOf('\non:\n'),yaml.indexOf('\npermissions:'));
 const patterns=releaseIgnorePatterns();
 assert.ok(Array.isArray(patterns));
 assert.doesNotMatch(events,/^  push:/m);
 assert.match(events,/^  workflow_call:/m);
 assert.doesNotMatch(events,/^  pull_request:/m);
 assert.deepEqual(patterns,["scripts/ci/**",".github/workflows/candidate-fast-forward.yml","AGENTS.md",".github/workflows/historical-release-recovery-proof.yml","scripts/read-historical-release-recovery.mjs","tests/historical-release-recovery-proof.test.mjs","scripts/sign-windows-release.ps1","tests/windows/local-store-signing.ps1","tests/windows/test_artifact_signing_migration_contract.py","tests/ci-*.test.mjs","tests/companion-mcp-*.test.mjs","tests/gen2/max-promotion-contract.test.mjs","tests/gen2/teacher-handoff-packet.test.mjs","tests/gen2/runtime-teacher-handoff.test.mjs",".github/workflows/linux-contracts-ci.yml",".github/workflows/mel-media-02-ci.yml",".github/workflows/gen2-36-platform-connectors-ci.yml",".github/workflows/max2-receipt-lab-contracts.yml",".github/workflows/companion-main-contracts-ci.yml",".github/workflows/companion-device-contracts-ci.yml",".github/workflows/companion-compute-contracts-ci.yml",".github/workflows/companion-benchmark-ui-ci.yml",".github/workflows/companion-independent-gpu-consent-ci.yml",".github/workflows/companion-native-compute-optin-ci.yml",".github/workflows/companion-local-ai-latency-ci.yml",".github/workflows/companion-ollama-result-route-ci.yml",".github/workflows/native-chat-companion-fallback-ci.yml",".github/workflows/mel-work-free-validation.yml",".github/workflows/mel-runtime-contracts-ci.yml",".github/workflows/mel-evidence-contracts-ci.yml",".github/workflows/mel-autonomy-contracts-ci.yml",".github/workflows/gen2-17-multi-cycle-ci.yml",".github/workflows/gen2-44-observability-ci.yml",".github/workflows/gen2-45-audit-ci.yml",".github/workflows/gen2-55-data-integrity-ci.yml",".github/workflows/mel-context-02-long-context-ci.yml",".github/workflows/mel-res-03-provider-escape-ci.yml",".github/workflows/mel-self-audit-supervisor-ci.yml",".github/workflows/companion-mcp-readonly.yml",".github/workflows/companion-proposal-contract.yml",".github/workflows/evolution-inbox-ci.yml",".github/workflows/professor-ui-audit-ci.yml",".github/workflows/device-triad-validation-ci.yml",".github/workflows/mini-android-windows-triad-audit.yml",".github/workflows/android-companion-maintenance-ci.yml",".github/workflows/mini-partition-preflight-ci.yml",".github/workflows/windows-native-triad-phase-contract.yml",".github/workflows/windows-triad-readonly-contract.yml",".github/workflows/companion-ui-snapshot-windows-ci.yml",".github/workflows/windows-release-build.yml","scripts/build-windows-release.ps1","scripts/verify-windows-release-package.py","tests/windows/test_signed_release_package_inventory.py","scripts/stage-windows-release-engine.ps1","tests/gen2/windows-release-contract.test.mjs",".github/workflows/companion-local-action-journal.yml",".github/workflows/companion-local-action-receipt-codec.yml","windows-companion/ViaLocalActionJournal.cs","windows-companion/ViaLocalImmediateConsentStore.cs","windows-companion/ViaLocalActionReceiptContract.cs","tests/windows/companion-local-action-journal-smoke.cs","tests/windows/companion-local-action-receipt-contract-smoke.cs",".github/workflows/shardvault-ci.yml",".github/workflows/shardvault-github-code-mirror.yml",".github/workflows/companion-auth-bootstrap-ci.yml","tests/shardvault-ci-single-owner.test.mjs","tests/companion-ci-concurrency.test.mjs","tests/mel-autonomous-release-dispatch.test.mjs","tests/autonomy-quality-gate.test.mjs","tests/cloud-bridge-execution.test.mjs","tests/work-improvement-watch.test.mjs",".github/workflows/roadmap-contract-revisions-ci.yml","tests/roadmap-contract-revision-policy.test.mjs","scripts/check-syntax.mjs",".github/workflows/companion-local-execution-fence.yml",".github/workflows/companion-windows-runtime-ci.yml",".github/workflows/linux-main-specialized-ci.yml",".github/workflows/main-authenticated-proofs.yml",".github/workflows/companion-resource-stage-readonly.yml",".github/workflows/gen2-36-authenticated-provider-smokes.yml","tests/companion-auth-bootstrap.test.mjs","tests/gen2/platform-auth-smoke-workflow.test.mjs","tests/release-weekly-heavy-proofs.test.mjs"]);
 const addedCiOnly = [".github/workflows/linux-main-specialized-ci.yml",".github/workflows/main-authenticated-proofs.yml",".github/workflows/companion-resource-stage-readonly.yml",".github/workflows/gen2-36-authenticated-provider-smokes.yml","tests/companion-auth-bootstrap.test.mjs","tests/gen2/platform-auth-smoke-workflow.test.mjs","tests/release-weekly-heavy-proofs.test.mjs"];
 for(const path of addedCiOnly)assert.ok(patterns.some(pattern=>pathMatches(pattern,path)),path);
 assert.ok(!patterns.some(pattern=>pathMatches(pattern,'scripts/stage-approved-companion-engine.py')));
 for(const path of ['src/**','package.json','wrangler.jsonc','.github/workflows/**','.github/workflows/deploy-cloudflare-release.yml','.github/workflows/mel-autonomous-production-release.yml','.github/workflows/full-candidate-ci.yml','.github/workflows/contingency-external-monitor.yml','scripts/**','tests/**'])assert.ok(!patterns.includes(path),path);
 assert.match(events,/^  schedule:\n    - cron: '7 \* \* \* \*'/m);
 assert.match(events,/^  workflow_dispatch:/m);assert.match(events,/^  workflow_run:/m);
});

test('completion gate uses the workflow file identity, not a mutable run title', () => {
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml', import.meta.url),'utf8');
 const gate=yaml.split('\n').find(line=>line.startsWith('    if:'));
 assert.ok(gate.includes("github.event.workflow_run.path == '.github/workflows/deploy-cloudflare-release.yml'"));
 assert.ok(gate.includes("github.event.workflow_run.repository.full_name == github.repository"));
 assert.ok(gate.includes("github.event.workflow_run.head_repository.full_name == github.repository"));
 assert.ok(gate.includes("github.event.workflow_run.status == 'completed'"));
 assert.ok(!gate.includes('github.event.workflow_run.name'));
});

test('runtime reconciliation cannot bypass branch protection, release batching or exact-SHA deduplication', async () => {
  const yaml = readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml', import.meta.url), 'utf8');
  for (const key of ['MEL_REQUIRE_PROTECTED_REFS','MEL_SKIP_ALREADY_ATTEMPTED_SHA','MEL_RELEASE_BATCH_WINDOW_MS']) {
    assert.ok(yaml.split('\n').find(line => line.includes(key + ':'))?.includes('inputs.reconcile_only == true'), key);
  }
});

test('Companion MCP test-only merges avoid immediate production requests, mixed product changes still trigger',()=>{
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 const patterns=releaseIgnorePatterns();
 const ignored=path=>patterns.some(pattern=>pathMatches(pattern,path));
 const requests=files=>files.some(path=>!ignored(path));
 const testFile='tests/companion-mcp-real-queue.test.mjs';
 assert.equal(requests([testFile]),false);
 assert.equal(requests([testFile,'src/devices/companion-mcp-control.js']),true);
 for(const path of ['src/index.js','package-lock.json','wrangler.jsonc','scripts/mel-release-reconcile-needed.mjs','.github/workflows/gen2-42-runtime-tick.yml','.github/workflows/github-action-relay.yml','.github/workflows/deploy-cloudflare-release.yml','tests/fixtures/companion-mcp-example.json'])assert.equal(ignored(path),false,path);
 assert.match(yaml,/^  schedule:/m);
 assert.match(yaml,/^  workflow_dispatch:/m);
 assert.match(yaml,/^  workflow_run:/m);
});


test('isolated Windows build and validation tooling does not request immediate MEL production publication',()=>{
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 const patterns=releaseIgnorePatterns();
 const requests=files=>files.some(path=>!patterns.some(pattern=>pathMatches(pattern,path)));
 const tooling=[".github/workflows/windows-release-build.yml","scripts/build-windows-release.ps1","scripts/verify-windows-release-package.py","tests/windows/test_signed_release_package_inventory.py","scripts/stage-windows-release-engine.ps1","tests/gen2/windows-release-contract.test.mjs",".github/workflows/companion-local-action-journal.yml",".github/workflows/companion-local-action-receipt-codec.yml",".github/workflows/shardvault-ci.yml",".github/workflows/shardvault-github-code-mirror.yml",".github/workflows/companion-auth-bootstrap-ci.yml","tests/shardvault-ci-single-owner.test.mjs","tests/companion-ci-concurrency.test.mjs","tests/autonomy-quality-gate.test.mjs","tests/cloud-bridge-execution.test.mjs","tests/work-improvement-watch.test.mjs",".github/workflows/roadmap-contract-revisions-ci.yml","tests/roadmap-contract-revision-policy.test.mjs","scripts/check-syntax.mjs",".github/workflows/companion-local-execution-fence.yml",".github/workflows/companion-windows-runtime-ci.yml"];
 assert.equal(requests(tooling),false);
 const runtimeConsolidation = [".github/workflows/companion-local-execution-fence.yml",".github/workflows/companion-windows-runtime-ci.yml","scripts/ci/companion-windows-runtime-scope.mjs","tests/ci-validation-policy.test.mjs"];
 assert.equal(requests(runtimeConsolidation),false);
 assert.equal(requests([...runtimeConsolidation,'assets/MEL-Computer-Companion.ps1']),true);
 for(const path of ['dist/MEL-Computer-Companion.ps1','assets/MEL-Computer-Companion.ps1','windows-companion/MEL-Companion.cs','src/index.js','package-lock.json','wrangler.jsonc','.github/workflows/deploy-cloudflare-release.yml','scripts/mel-autonomous-release-dispatch.mjs'])assert.equal(requests([...tooling,path]),true,path);
 assert.match(yaml,/^  schedule:/m);assert.match(yaml,/^  workflow_dispatch:/m);assert.match(yaml,/^  workflow_run:/m);
});

test('Windows package preparation alone defers MEL, but distributing engine bytes or server changes does not',()=>{
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 const patterns=releaseIgnorePatterns();
 const requests=files=>files.some(path=>!patterns.some(p=>pathMatches(p,path)));
 const tooling=["scripts/verify-windows-release-package.py","tests/windows/test_signed_release_package_inventory.py","scripts/stage-windows-release-engine.ps1"];
 for(const path of tooling)assert.equal(requests([path]),false,path);
 assert.equal(requests([...tooling,'.github/workflows/windows-release-build.yml']),false);
 for(const path of ['dist/MEL-Computer-Companion.ps1','assets/MEL-Computer-Companion.ps1','windows-companion/MEL-Companion.cs','src/index.js','wrangler.jsonc','package-lock.json','.github/workflows/deploy-cloudflare-release.yml','scripts/mel-autonomous-release-dispatch.mjs'])assert.equal(requests([...tooling,path]),true,path);
 const windows=readFileSync(new URL('../.github/workflows/windows-release-build.yml',import.meta.url),'utf8');
 const trigger=windows.slice(windows.indexOf('  push:'),windows.indexOf('  workflow_dispatch:'));
 for(const path of tooling)assert.ok([...trigger.matchAll(/^      - '([^']+)'$/gm)].some(m=>pathMatches(m[1],path)),path);
 assert.match(yaml,/^  schedule:/m);assert.match(yaml,/^  workflow_dispatch:/m);assert.match(yaml,/^  workflow_run:/m);
});

test('native journal-only changes defer MEL while mixed runtime changes request immediate publication',()=>{
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 const patterns=releaseIgnorePatterns();
 const requests=files=>files.some(path=>!patterns.some(p=>pathMatches(p,path)));
 const native=['windows-companion/ViaLocalActionJournal.cs','windows-companion/ViaLocalImmediateConsentStore.cs','windows-companion/ViaLocalActionReceiptContract.cs','tests/windows/companion-local-action-journal-smoke.cs','tests/windows/companion-local-action-receipt-contract-smoke.cs'];
 assert.equal(requests(native),false);
 for(const path of native)assert.equal(requests([path]),false,path);
 for(const path of ['src/index.js','windows-companion/MEL-Companion.cs','assets/MEL-Computer-Companion.ps1','package-lock.json','wrangler.jsonc'])assert.equal(requests([...native,path]),true,path);
});

test('isolated regression fixtures do not request immediate production but mixed product changes do',()=>{
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 const patterns=releaseIgnorePatterns();
 const requests=files=>files.some(path=>!patterns.some(p=>pathMatches(p,path)));
 for(const path of ['tests/mel-autonomous-release-dispatch.test.mjs','tests/cloud-bridge-execution.test.mjs','tests/work-improvement-watch.test.mjs','tests/roadmap-contract-revision-policy.test.mjs']){
  assert.equal(requests([path]),false,path);
  assert.equal(requests([path,'src/index.js']),true,path);
  assert.equal(requests([path,'scripts/mel-autonomous-release-dispatch.mjs']),true,path);
 }
});

test('consolidated read-only qualification definitions alone do not request immediate production',()=>{
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 const patterns=releaseIgnorePatterns();
 const requests=files=>files.some(path=>!patterns.some(p=>pathMatches(p,path)));
 const tooling=[".github/workflows/mel-media-02-ci.yml",".github/workflows/gen2-36-platform-connectors-ci.yml",".github/workflows/max2-receipt-lab-contracts.yml"];
 assert.equal(requests([...tooling,'scripts/ci/linux-contracts-plan.mjs','tests/ci-linux-contracts-plan.test.mjs']),false);
 for(const path of ['src/evolution/max2-runtime-handoff.js','src/media/workers-ai-media-capabilities.js','src/connectors/github.js','wrangler.jsonc','package-lock.json','.github/workflows/deploy-cloudflare-release.yml','.github/workflows/gen2-42-runtime-tick.yml']) assert.equal(requests([...tooling,path]),true,path);
 assert.match(yaml,/^  schedule:/m);
 assert.match(yaml,/^  workflow_dispatch:/m);
 assert.match(yaml,/^  workflow_run:/m);
});


test('agent instructions, read-only recovery and native signing tooling do not request immediate production',()=>{
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 const patterns=releaseIgnorePatterns();
 const requests=files=>files.some(path=>!patterns.some(p=>pathMatches(p,path)));
 const isolated=["AGENTS.md",".github/workflows/historical-release-recovery-proof.yml","scripts/read-historical-release-recovery.mjs","tests/historical-release-recovery-proof.test.mjs","scripts/sign-windows-release.ps1","tests/windows/local-store-signing.ps1","tests/windows/test_artifact_signing_migration_contract.py"];
 for(const path of isolated)assert.equal(requests([path]),false,path);
 assert.equal(requests(isolated),false);
 for(const path of ['scripts/companion-historical-fence-release-policy.mjs','scripts/read-production-provenance.mjs','.github/workflows/deploy-cloudflare-release.yml','src/index.js','wrangler.jsonc','dist/MEL-Computer-Companion.ps1','assets/MEL-Computer-Companion.ps1'])assert.equal(requests([...isolated,path]),true,path);
 const recovery=readFileSync(new URL('../.github/workflows/historical-release-recovery-proof.yml',import.meta.url),'utf8');
 const linux=readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml',import.meta.url),'utf8');
 for(const path of isolated.slice(1,4))assert.ok(linux.includes("      - '"+path+"'"),path);
 assert.doesNotMatch(recovery,/^  pull_request:/m);
 assert.match(recovery,/^  workflow_dispatch:/m);
 const windows=readFileSync(new URL('../.github/workflows/windows-release-build.yml',import.meta.url),'utf8');
 assert.ok(windows.includes("'scripts/*windows-release*.ps1'"));
 assert.ok(windows.includes('test_artifact_signing_migration_contract.py'));
 assert.ok(windows.includes("      - 'tests/windows/local-store-signing.ps1'"));
 assert.match(yaml,/^  schedule:/m);assert.match(yaml,/^  workflow_dispatch:/m);assert.match(yaml,/^  workflow_run:/m);
});


test('candidate synchronization tooling alone does not request immediate production',()=>{
 const yaml=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 const patterns=releaseIgnorePatterns();
 const requests=files=>files.some(path=>!patterns.some(p=>pathMatches(p,path)));
 const ci=['.github/workflows/candidate-fast-forward.yml','scripts/ci/candidate-sync-coalescence.mjs','tests/ci-candidate-sync-coalescence.test.mjs'];
 assert.equal(requests(ci),false);
 for(const path of ['src/index.js','scripts/mel-autonomous-release-dispatch.mjs','.github/workflows/deploy-cloudflare-release.yml','.github/workflows/full-candidate-ci.yml'])assert.equal(requests([...ci,path]),true,path);
});


test('only the canonical main synchronizer listens to main push and calls protected production reconciliation',()=>{
 const candidate=readFileSync(new URL('../.github/workflows/candidate-fast-forward.yml',import.meta.url),'utf8');
 const release=readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml',import.meta.url),'utf8');
 assert.match(candidate,/^  push:\n    branches: \[main\]/m);
 assert.doesNotMatch(release,/^  push:/m);
 assert.match(release,/^  workflow_call:/m);
 assert.match(candidate,/uses: \.\/\.github\/workflows\/mel-autonomous-production-release\.yml\n    with:\n      reconcile_only: true/);
 assert.match(candidate,/needs\.fast-forward\.outputs\.release_request != 'false'/);
 assert.match(candidate,/release_request: .*steps\.release_route\.outputs\.request/);
 assert.match(release,/group: mel-autonomous-production-release-promotion/);
 assert.match(release,/github\.event_name == 'workflow_call'.*inputs\.reconcile_only == true/);
 for(const key of ['MEL_REQUIRE_PROTECTED_REFS','MEL_SKIP_ALREADY_ATTEMPTED_SHA','MEL_RELEASE_BATCH_WINDOW_MS'])assert.ok(release.split('\n').find(line=>line.includes(key+':')).includes('inputs.reconcile_only == true'));
});


// Regression: a successful or failed OAuth maintenance run must not count as
// the exact-SHA MEL deployment. Real failed deploys still never auto-retry.
test('OAuth-only completion does not suppress the actual MEL release', async () => {
  const { reconcileDueRelease } = await import('../scripts/mel-release-reconcile-needed.mjs');
  const now=1797177600000;
  for (const mode of ['oauth-failure','oauth-success','main-failure','unknown','incomplete','oauth-recent','older-oauth-recent','older-mel-recent']) {
    const oauth=mode.includes('oauth');
    const row={id:501,event:'workflow_dispatch',head_sha:mode.startsWith('older-')?OLD_SHA:MAIN_SHA,status:'completed',
      conclusion:mode==='oauth-success'?'success':'failure',
      created_at:new Date(now-(mode.endsWith('recent')?1000:7200000)).toISOString()};
    const jobs=[
      {name:'deploy',status:'completed',conclusion:oauth||mode==='incomplete'?'skipped':'failure'},
      {name:'Prepare or publish owner-approved OAuth Worker refresh',status:'completed',conclusion:mode==='unknown'?'skipped':row.conclusion},
    ];
    let releaseSha=MAIN_SHA;
    const posts=[];
    const fakeFetch=async(url,request)=>{
      const path=new URL(url).pathname;
      const response=body=>({ok:true,status:200,json:async()=>body});
      if(path.endsWith('/branches/main'))return response({protected:true,commit:{sha:MAIN_SHA}});
      if(path.endsWith('/branches/'+RELEASE_BRANCH))return response({protected:true,commit:{sha:releaseSha}});
      if(path.endsWith('/actions/workflows/deploy-cloudflare-release.yml/runs'))return response({workflow_runs:[row]});
      if(path.endsWith('/actions/runs/501/jobs'))return response({total_count:mode==='incomplete'?3:2,jobs});
      if(path.endsWith('/actions/workflows/mel-autonomous-production-release.yml/runs'))return response({workflow_runs:[]});
      if(path.endsWith('/dispatches')){posts.push(JSON.parse(request.body));return {ok:true,status:204};}
      throw Error('UNEXPECTED:'+path);
    };
    const accepted=oauth;
    const result=await requestAutonomousRelease({token:'TEST_ONLY',fetchImpl:fakeFetch,
      requireProtectedRefs:true,completedReleaseSha:row.head_sha,completedReleaseRunId:'501',
      skipPreviouslyCompletedSha:true,batchWindowMs:3600000,now});
    assert.equal(result.accepted,accepted,mode);
    if(mode==='older-mel-recent')assert.equal(result.reason,'RELEASE_BATCH_WINDOW');
    if(accepted){
      assert.equal(posts[0].inputs.owner_max_autorelease,'false');
      assert.equal(posts[0].inputs.expected_sha,MAIN_SHA);
    }
    const reconcile=await reconcileDueRelease({proof:{ok:true,max_autonomy:true,paused:false},
      token:'TEST_ONLY',fetchImpl:fakeFetch,now});
    assert.equal(reconcile.requested,accepted,mode);
    if(mode==='older-mel-recent')assert.equal(reconcile.reason,'RELEASE_BATCH_WINDOW');
    assert.equal(posts.length,accepted?2:0,mode);
  }
});
