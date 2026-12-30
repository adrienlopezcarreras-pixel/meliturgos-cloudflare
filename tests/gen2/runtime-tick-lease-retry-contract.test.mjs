import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

test('GEN2-42 tick uses GitHub Actions OIDC and no Cloudflare D1/R2 or Worker secret mutation', async () => {
  const source = await readFile(new URL('../../.github/workflows/gen2-42-runtime-tick.yml', import.meta.url), 'utf8');
  assert.match(source, /id-token:\s*write/);
  assert.match(source, /ACTIONS_ID_TOKEN_REQUEST_URL/);
  assert.match(source, /audience=meliturgos-worker/);
  assert.match(source, /x-mel-github-oidc: \$OIDC_TOKEN/);
  assert.doesNotMatch(source, /create-gen2-42-bootstrap-challenge\.mjs/);
  assert.doesNotMatch(source, /CLOUDFLARE_API_TOKEN/);
  assert.doesNotMatch(source, /CLOUDFLARE_ACCOUNT_ID/);
  assert.doesNotMatch(source, /MEL_R2_BUCKET/);
  assert.doesNotMatch(source, /wrangler secret put MEL_GEN2_42_BOOTSTRAP_TOKEN/);
});

test('GEN2-42 production tick shares the release-proof concurrency group and never cancels active stress', async () => {
  const source = await readFile(new URL('../../.github/workflows/gen2-42-runtime-tick.yml', import.meta.url), 'utf8');
  assert.match(source, /  tick:\s*\n[\s\S]*?    concurrency:\s*\n      group: mel-launch-bootstrap-token/);
  assert.doesNotMatch(source.slice(0, source.indexOf('jobs:')), /^concurrency:/m);
  assert.match(source, /cancel-in-progress:\s*false/);
  assert.match(source, /SKIPPED_LEASE_BUSY/);
});

test('GEN2-42 records lease contention without inventing progress or recursively dispatching', async () => {
  const source = await readFile(new URL('../../.github/workflows/gen2-42-runtime-tick.yml', import.meta.url), 'utf8');
  assert.match(source, /AUTONOMY_LEASE_CONTENTION_DEFERRED/);
  assert.doesNotMatch(source, /AUTONOMY_LEASE_BUSY_AFTER_RETRIES/);
  assert.match(source, /if \[ "\$BLOCK" = "AUTONOMY_RUNTIME_LEASE_BUSY" \]; then\s+echo "AUTONOMY_CHAIN_DEFERRED_LEASE_BUSY"\s+exit 0/);
  assert.match(source, /tick_status:body\?\.tick_status\|\|null/);
  assert.match(source, /advanced:body\?\.advanced===true/);
});

test('GEN2-42 targeted mission exits both dispatch paths before reading tick proof or scheduling any unscoped work', async () => {
  const source = await readFile(new URL('../../.github/workflows/gen2-42-runtime-tick.yml', import.meta.url), 'utf8');
  const steps = [
    ['Dispatch approved package to primary cloud executor', 'Continue event-driven autonomy while work is advancing'],
    ['Continue event-driven autonomy while work is advancing', 'Upload sanitized tick proof'],
  ];
  for (const [name, nextName] of steps) {
    const marker = `      - name: ${name}\n`;
    const nextMarker = `      - name: ${nextName}\n`;
    const start = source.indexOf(marker);
    assert.notEqual(start, -1, `missing step: ${name}`);
    const end = source.indexOf(nextMarker, start + marker.length);
    assert.notEqual(end, -1, `missing next step after ${name}`);
    const section = source.slice(start, end);
    assert.ok(section.includes("ONLY_JOB_ID: ${{ inputs.only_job_id || '' }}"), `missing focused input in ${name}`);
    const scriptStart = section.indexOf('        run: |\n');
    assert.notEqual(scriptStart, -1, `missing Bash script for ${name}`);
    const script = section.slice(scriptStart + '        run: |\n'.length)
      .split('\n').map(line => line.startsWith('          ') ? line.slice(10) : line).join('\n');
    const result = spawnSync('bash', ['-c', script], {
      encoding: 'utf8',
      timeout: 3000,
      env: { ...process.env, ONLY_JOB_ID: 'mel-founder-01', CHAIN_DEPTH: '0', GH_TOKEN: 'not-required' },
    });
    assert.equal(result.status, 0, `${name}: ${result.stderr || result.error || ''}`);
    assert.match(result.stdout, /FOCUSED_TICK_NO_AUTOMATIC_CHAIN/, name);
    assert.doesNotMatch(result.stdout, /CLOUD_BRIDGE_DISPATCHED|AUTONOMY_CHAIN_CONTINUED/, name);
  }
});

test('GEN2-42 defers a no-progress tick with a claimed mission instead of recursively dispatching', async () => {
  const source = await readFile(new URL('../../.github/workflows/gen2-42-runtime-tick.yml', import.meta.url), 'utf8');
  const start = source.indexOf('      - name: Continue event-driven autonomy while work is advancing\n');
  const end = source.indexOf('      - name: Upload sanitized tick proof\n', start);
  assert.ok(start >= 0 && end > start, 'autonomy continuation step exists');
  const section = source.slice(start, end);
  const index = section.indexOf('        run: |\n');
  assert.ok(index >= 0, 'continuation has a Bash script');
  const script = section.slice(index + '        run: |\n'.length)
    .split('\n').map(line => line.startsWith('          ') ? line.slice(10) : line).join('\n');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mel-claimed-tick-'));
  try {
    const proof = {
      advanced: false, paused: false, max_autonomy: true,
      bridge_preparation_ready: false,
      progress: { work_remaining: true, waiting_external: false, block_reason: null,
        active_jobs: 1, job_id: 'job-claimed', job_status: 'CLAIMED' },
      watchdog: { tripped: false },
    };
    fs.writeFileSync(path.join(dir, 'gen2-42-runtime-tick-proof.json'), JSON.stringify(proof));
    const result = spawnSync('bash', ['-c', script], {
      cwd: dir, encoding: 'utf8', timeout: 5000,
      env: { ...process.env, ONLY_JOB_ID: '', CHAIN_DEPTH: '0', GH_TOKEN: 'unused' },
    });
    assert.equal(result.status, 0, result.stderr || result.error?.message);
    assert.match(result.stdout, /AUTONOMY_CHAIN_DEFERRED_ACTIVE_CLAIM job_id=job-claimed/);
    assert.doesNotMatch(result.stdout, /AUTONOMY_CHAIN_CONTINUED|CLOUD_BRIDGE_DISPATCHED/);
    assert.equal(fs.existsSync(path.join(dir, 'autonomy-next-dispatch.json')), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});


test('GEN2-42 sanitized tick proof carries only known local Companion readiness codes', async () => {
  const source = await readFile(new URL('../../.github/workflows/gen2-42-runtime-tick.yml', import.meta.url), 'utf8');
  assert.match(source, /local_pc:\['COMPANION_OFFLINE_OR_NOT_AUTHORIZED','COMPANION_NO_ACTIVE_WINDOWS_DEVICE','COMPANION_REMOTE_ACCESS_DISABLED','COMPANION_HEARTBEAT_STALE','COMPANION_DEVICE_LOOKUP_FAILED','LOCAL_COMPUTE_DISABLED','LOCAL_DB_UNAVAILABLE','LOCAL_CHECK_FAILED','LOCAL_UNAVAILABLE'\]\.includes\(body\?\.local_pc\)\?body\.local_pc:null/);
  assert.match(source, /local_pc_reason:\['COMPANION_NO_ACTIVE_WINDOWS_DEVICE','COMPANION_REMOTE_ACCESS_DISABLED','COMPANION_HEARTBEAT_STALE','COMPANION_DEVICE_LOOKUP_FAILED'\]\.includes\(body\?\.local_pc_reason\)\?body\.local_pc_reason:null/);
});

test('runtime release reconciliation only dispatches after the current hourly window and never duplicates completed or active releases', async () => {
  const { reconcileDueRelease } = await import('../../scripts/mel-release-reconcile-needed.mjs');
  const main = 'a'.repeat(40), old = 'b'.repeat(40), now = 1796219000000;
  const proof = { ok: true, max_autonomy: true, paused: false };
  async function check({ runs = [], promotions = [], activeProof = proof, protectedRefs = true } = {}) {
    const posts = [];
    const result = await reconcileDueRelease({ proof: activeProof, token: 'test-only', now, fetchImpl: async (url, options) => {
      if (options.method === 'POST') { posts.push(JSON.parse(options.body)); return { ok: true, status: 204 }; }
      const body = url.endsWith('/branches/main') ? { protected: protectedRefs, commit: { sha: main } }
        : url.includes('/branches/release/') ? { protected: protectedRefs, commit: { sha: old } }
        : url.includes('/deploy-cloudflare-release.yml/runs?') ? { workflow_runs: runs }
        : { workflow_runs: promotions };
      return { ok: true, status: 200, json: async () => body };
    } });
    return { result, posts };
  }
  const done = { status: 'completed', head_sha: old, created_at: new Date(now - 3600001).toISOString() };
  const due = await check({ runs: [done] });
  assert.equal(due.result.requested, true);
  assert.deepEqual(due.posts, [{ ref: 'main', inputs: { reconcile_only: 'true' } }]);
  for (const [options, reason] of [
    [{ activeProof: { ...proof, paused: true } }, 'OWNER_MAX_NOT_ACTIVE'],
    [{ activeProof: { ...proof, paused: undefined } }, 'OWNER_MAX_NOT_ACTIVE'],
    [{ activeProof: { ...proof, paused: null } }, 'OWNER_MAX_NOT_ACTIVE'],
    [{ activeProof: { ...proof, paused: 'false' } }, 'OWNER_MAX_NOT_ACTIVE'],
    [{ activeProof: { ...proof, paused: 0 } }, 'OWNER_MAX_NOT_ACTIVE'],
    [{ protectedRefs: false }, 'PROTECTED_REFS_REQUIRED'],
    [{ runs: [{ ...done, status: 'in_progress' }] }, 'PRODUCTION_DEPLOY_ALREADY_ACTIVE'],
    [{ runs: [{ ...done, head_sha: main }] }, 'LATEST_MAIN_ALREADY_ATTEMPTED'],
    [{ runs: [{ ...done, created_at: new Date(now - 3599999).toISOString() }] }, 'RELEASE_BATCH_WINDOW'],
    [{ runs: [done], promotions: [{ status: 'pending' }] }, 'RELEASE_PROMOTION_ALREADY_ACTIVE'],
  ]) {
    const held = await check(options);
    assert.deepEqual(held.posts, []);
    assert.equal(held.result.reason, reason);
  }
  const source = await readFile(new URL('../../.github/workflows/gen2-42-runtime-tick.yml', import.meta.url), 'utf8');
  assert.match(source, /if: github\.ref == 'refs\/heads\/main' && !inputs\.only_job_id/);
  assert.ok(source.indexOf('Build sanitized tick proof') < source.indexOf('run: node scripts/mel-release-reconcile-needed.mjs'));
});

test('release reconciliation reads explicit owner state from the authenticated raw response', async () => {
  const source = await readFile(new URL('../../scripts/mel-release-reconcile-needed.mjs', import.meta.url), 'utf8');
  assert.match(source, /reconcileDueRelease\(\{ proof: JSON\.parse\(readFileSync\('tick-response\.raw\.json','utf8'\)\)/);
  assert.doesNotMatch(source, /readFileSync\('gen2-42-runtime-tick-proof\.json'/);
});

test('GEN2-42 provider outage with no active job does not burn the remaining recursive tick budget', async () => {
  const source = await readFile(new URL('../../.github/workflows/gen2-42-runtime-tick.yml', import.meta.url), 'utf8');
  const start = source.indexOf('      - name: Continue event-driven autonomy while work is advancing\n');
  const end = source.indexOf('      - name: Upload sanitized tick proof\n', start);
  assert.ok(start >= 0 && end > start);
  const section = source.slice(start, end);
  const index = section.indexOf('        run: |\n');
  assert.ok(index >= 0);
  const script = section.slice(index + '        run: |\n'.length)
    .split('\n').map(line => line.startsWith('          ') ? line.slice(10) : line).join('\n');
  const fs = await import('node:fs');
  const os = await import('node:os');
  const path = await import('node:path');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mel-provider-outage-tick-'));
  try {
    // Shell-local stub: never resolve the real curl through Windows/MSYS PATH.
    const mockScript = 'curl() { printf dispatched > curl-called; printf 204; }\n' + script;
    const base = { advanced:false, paused:false, max_autonomy:true, bridge_preparation_ready:false,
      progress:{advanced:false,work_remaining:true,waiting_external:false,block_reason:'ALL_PROVIDERS_FAILED',
        active_jobs:0,job_id:'approved-mission',job_status:'TEACHER_APPROVED'},
      watchdog:{tripped:false} };
    const cases = [
      ['outage', {}, {}, '19', 0, 'AUTONOMY_CHAIN_DEFERRED_PROVIDER_OUTAGE', false],
      ['outage at cap', {}, {}, '20', 0, 'AUTONOMY_CHAIN_DEFERRED_PROVIDER_OUTAGE', false],
      ['real progress', {advanced:true}, {advanced:true}, '19', 0, 'AUTONOMY_CHAIN_CONTINUED', true],
      ['other block', {}, {block_reason:'OTHER_TRANSIENT_BLOCK'}, '19', 0, 'AUTONOMY_CHAIN_CONTINUED', true],
      ...['MAX2_RETIRED','MAX2_RUNTIME_DISABLED','MAX2_LOCAL_RUNTIME_DISABLED','MAX2_REPAIR_RUNTIME_DISABLED','MAX2_LOCAL_PUBLICATION_DISABLED','MAX2_REPAIR_REAUTHORIZATION_REQUIRED','MAX2_CANDIDATE_HEAD_UNAVAILABLE'].flatMap(block => [
        [block+' MAX on', {}, {block_reason:block,waiting_external:true}, '19', 0, 'AUTONOMY_CHAIN_DEFERRED_MAX2_EXPLICIT_WAIT', false],
        [block+' MAX off', {max_autonomy:false}, {block_reason:block,waiting_external:true}, '19', 0, 'AUTONOMY_CHAIN_DEFERRED_MAX2_EXPLICIT_WAIT', false],
      ]),
      ['MAX2 transient authority wait', {max_autonomy:false}, {block_reason:'MAX2_RUNTIME_AUTHORITY_REQUIRED',waiting_external:true}, '19', 0, 'AUTONOMY_CHAIN_CONTINUED', true],
      ['MAX2 explicit wait without external evidence', {}, {block_reason:'MAX2_RUNTIME_DISABLED',waiting_external:false}, '19', 0, 'AUTONOMY_CHAIN_CONTINUED', true],
      ['MAX2 missing candidate without external evidence', {}, {block_reason:'MAX2_CANDIDATE_HEAD_UNAVAILABLE',waiting_external:false}, '19', 0, 'AUTONOMY_CHAIN_CONTINUED', true],
      ['MAX2 candidate available after progress', {advanced:true}, {block_reason:'MAX2_CANDIDATE_HEAD_UNAVAILABLE',waiting_external:false}, '19', 0, 'AUTONOMY_CHAIN_CONTINUED', true],
      ['MAX2 genuine progress with another external wait', {advanced:true}, {block_reason:'MAX2_CANDIDATE_HEAD_UNAVAILABLE',waiting_external:true}, '19', 0, 'AUTONOMY_CHAIN_WAITING_EXTERNAL_CLOUD_PROOF', false],
      ['MAX2 progress remains eligible', {advanced:true}, {block_reason:'MAX2_RUNTIME_DISABLED',waiting_external:false}, '19', 0, 'AUTONOMY_CHAIN_CONTINUED', true],
      ['active jobs', {}, {active_jobs:1}, '19', 0, 'AUTONOMY_CHAIN_CONTINUED', true],
      ['unknown job count', {}, {active_jobs:null}, '19', 0, 'AUTONOMY_CHAIN_CONTINUED', true],
      ['different job state', {}, {job_status:'QUEUED'}, '19', 0, 'AUTONOMY_CHAIN_CONTINUED', true],
      ['watchdog trip', {watchdog:{tripped:true}}, {}, '19', 67, 'MAX_PROGRESS_WATCHDOG_TRIPPED', false],
      ['owner paused', {paused:true}, {}, '19', 0, 'AUTONOMY_CHAIN_IDLE', false],
    ];
    for (const [label,top,progress,depth,status,marker,dispatch] of cases) {
      for (const f of ['curl-called','autonomy-next-dispatch.json'])fs.rmSync(path.join(dir,f),{force:true});
      const proof={...base,...top,progress:{...base.progress,...progress}};
      fs.writeFileSync(path.join(dir,'gen2-42-runtime-tick-proof.json'), JSON.stringify(proof));
      const result=spawnSync('bash',['-c',mockScript],{
        cwd:dir,encoding:'utf8',timeout:10000,
        env:{...process.env,ONLY_JOB_ID:'',CHAIN_DEPTH:depth,GH_TOKEN:'mock-only',GITHUB_REPOSITORY:'test/repo'}
      });
      assert.equal(result.status,status,label+': '+(result.stderr||result.error||''));
      assert.ok(result.stdout.includes(marker),label+': '+result.stdout);
      assert.equal(fs.existsSync(path.join(dir,'curl-called')),dispatch,label);
      assert.equal(fs.existsSync(path.join(dir,'autonomy-next-dispatch.json')),dispatch,label);
    }
    assert.match(source,/cron: '17 \* \* \* \*'/);
    assert.ok(source.includes('AUTONOMY_CHAIN_PROVIDER_RETRY_WAIT'));
    assert.ok(source.includes('group: mel-launch-bootstrap-token'));
  } finally { fs.rmSync(dir,{recursive:true,force:true}); }
});

test('MAX reuses only an original exact-SHA protected-main contract execution, never a skipped or foreign proof', async () => {
  const { findContractProof } = await import('../../scripts/ci/max-tick-contract-reuse.mjs');
  const repo = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
  const sha = 'a'.repeat(40);
  const env = { GITHUB_REPOSITORY: repo, GITHUB_REF: 'refs/heads/main', GITHUB_REF_PROTECTED: 'true',
    GITHUB_SHA: sha, GITHUB_EVENT_NAME: 'workflow_dispatch', GITHUB_RUN_ID: '99', GH_TOKEN: 'test-only' };
  const run = { id: 12, head_sha: sha, head_branch: 'main', path: '.github/workflows/gen2-42-runtime-tick.yml',
    event: 'workflow_dispatch', repository: { full_name: repo }, head_repository: { full_name: repo } };
  const job = { id: 34, name: 'contract', head_sha: sha, status: 'completed', conclusion: 'success',
    steps: ['Install exact lockfile', 'Syntax gate', 'Dev Bridge and bootstrap runtime contracts']
      .map(name => ({ name, status: 'completed', conclusion: 'success' })) };
  async function check(runs, jobs, override = {}) {
    return findContractProof({ env: { ...env, ...override }, fetchImpl: async url => ({
      ok: true, json: async () => url.includes('/jobs?') ? { jobs } : { workflow_runs: runs },
    }) });
  }
  assert.deepEqual(await check([run], [job]), { reuse: true, reason: 'EXACT_SHA_CONTRACT_PROOF', run_id: 12, job_id: 34 });
  for (const runs of [[{ ...run, head_sha: 'b'.repeat(40) }], [{ ...run, id: 99 }],
    [{ ...run, head_branch: 'candidate' }], [{ ...run, event: 'pull_request' }],
    [{ ...run, head_repository: { full_name: 'foreign/repo' } }], [{ ...run, path: '.github/workflows/other.yml' }]]) {
    assert.equal((await check(runs, [job])).reuse, false);
  }
  for (const j of [{ ...job, head_sha: 'b'.repeat(40) }, { ...job, conclusion: 'failure' },
    { ...job, status: 'in_progress' }, { ...job, steps: job.steps.slice(0, 2) },
    { ...job, steps: job.steps.map(s => ({ ...s, conclusion: 'skipped' })) }]) {
    assert.equal((await check([run], [j])).reuse, false);
  }
  assert.equal((await check([run], [job], { GITHUB_REF_PROTECTED: 'false' })).reuse, false);
  assert.equal((await check([run], [job], { GITHUB_REF: 'refs/heads/ops/gen2-42-runtime-tick' })).reuse, false);
  const unavailable = await findContractProof({ env, fetchImpl: async () => { throw Error('offline'); } });
  assert.equal(unavailable.reuse, false);
});

test('MAX transport does not reinstall dependencies after contract validation, and proof misses run all original gates', async () => {
  const source = await readFile(new URL('../../.github/workflows/gen2-42-runtime-tick.yml', import.meta.url), 'utf8');
  const contract = source.slice(source.indexOf('  contract:'), source.indexOf('  tick:'));
  assert.equal((contract.match(/if: steps\.contract_reuse\.outputs\.reuse != 'true'/g) || []).length, 3);
  assert.match(contract, /run: npm ci/);
  assert.match(contract, /run: npm run check/);
  assert.match(contract, /run: node --test/);
  const transport = source.slice(source.indexOf('  tick:'));
  assert.match(transport, /needs: contract/);
  assert.doesNotMatch(transport, /run: npm ci|cache: npm/);
  assert.match(transport, /audience=meliturgos-worker/);
  for (const path of ['scripts/mel-release-reconcile-needed.mjs','scripts/mel-autonomous-release-dispatch.mjs']) {
    const helper = await readFile(new URL('../../' + path, import.meta.url), 'utf8');
    for (const match of helper.matchAll(/^import .* from ['"]([^'"]+)['"];/gm)) {
      assert.ok(match[1].startsWith('node:') || match[1].startsWith('./'), 'transport imports only builtins and checked-in helpers');
    }
  }
});

// The actual Bash continuation must hand off a cooldown without sleeping,
// dispatching, or retaining the production lock. The dependent job owns only
// the timer and ordinary workflow request, not the authenticated runtime.
test('MAX provider cooldown releases the production lock before waiting', async () => {
  const source = await readFile(new URL('../../.github/workflows/gen2-42-runtime-tick.yml', import.meta.url), 'utf8');
  const start = source.indexOf('      - name: Continue event-driven autonomy while work is advancing\n');
  const end = source.indexOf('      - name: Upload sanitized tick proof\n', start);
  const retryStart = source.indexOf('\n  provider-retry:');
  assert.ok(start >= 0 && end > start && retryStart > end);
  const section = source.slice(start,end);
  const script = section.slice(section.indexOf('        run: |\n')+'        run: |\n'.length)
    .split('\n').map(line=>line.startsWith('          ')?line.slice(10):line).join('\n');
  const retry = source.slice(retryStart);
  assert.match(source.slice(0,retryStart), /provider_retry_at: \$\{\{ steps\.continuation\.outputs\.provider_retry_at \}\}/);
  assert.doesNotMatch(section,/^\s*sleep\s/m);
  assert.match(retry,/needs: tick/);
  assert.doesNotMatch(retry,/mel-launch-bootstrap-token|id-token:\s*write|api\/internal\/release-launch-bootstrap/);
  assert.match(retry,/\[\[ "\$NEXT_DEPTH" =~ \^\[12\]\$ \]\]/);
  assert.match(retry,/if \[ "\$REMAINING" -gt 360000 \]/);
  assert.match(retry,/sleep "\$WAIT"/);
  assert.match(retry,/test "\$CODE" = "204"/);
  const fs = await import('node:fs'), os = await import('node:os'), path = await import('node:path');
  const dir=fs.mkdtempSync(path.join(os.tmpdir(),'mel-unlocked-cooldown-'));
  try {
    const output=path.join(dir,'output');
    const deadline=Date.now()+180000;
    const proof={advanced:false,paused:false,max_autonomy:true,bridge_preparation_ready:false,
      progress:{work_remaining:true,waiting_external:true,block_reason:'DEFERRED_PROVIDER_RETRY_PENDING',
        provider_retry_after:deadline,active_jobs:1},watchdog:{tripped:false}};
    for(const [label,p,depth,expected] of [
      ['valid',proof,'0',true],
      ['last bounded pass',proof,'2',false],
      ['too long',{...proof,progress:{...proof.progress,provider_retry_after:Date.now()+3601000}},'0',false],
      ['paused',{...proof,paused:true},'0',false],
      ['max off',{...proof,max_autonomy:false,progress:{...proof.progress,work_remaining:false}},'0',false],
      ['expired',{...proof,progress:{...proof.progress,provider_retry_after:Date.now()-1000}},'0',false],
    ]){
      fs.writeFileSync(output,'');
      fs.writeFileSync(path.join(dir,'gen2-42-runtime-tick-proof.json'),JSON.stringify(p));
      const result=spawnSync('bash',['-c',script],{cwd:dir,encoding:'utf8',timeout:5000,
        env:{...process.env,GITHUB_OUTPUT:output,ONLY_JOB_ID:'',CHAIN_DEPTH:depth,GH_TOKEN:'unused'}});
      assert.equal(result.status,0,label+': '+(result.stderr||result.error||''));
      const written=fs.readFileSync(output,'utf8');
      if(expected) assert.equal(written,'provider_retry_at='+deadline+'\nprovider_retry_depth=1\n');
      else assert.equal(written,'',label);
      assert.equal(fs.existsSync(path.join(dir,'autonomy-next-dispatch.json')),false,label);
    }
  } finally {fs.rmSync(dir,{recursive:true,force:true});}
});
