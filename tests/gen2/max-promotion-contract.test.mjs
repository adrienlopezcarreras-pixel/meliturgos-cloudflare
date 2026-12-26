import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';

const read = path => readFile(new URL('../../' + path, import.meta.url), 'utf8');

test('MEL candidate is kept in sync with main and promoted only under MAX with green full CI', async () => {
  const s = await read('.github/workflows/mel-candidate-promotion.yml');
  assert.match(s, /cron: '37 \* \* \* \*'/);
  assert.match(s, /CANDIDATE_FAST_FORWARDED_TO_MAIN/);
  assert.match(s, /MAIN_MERGED_INTO_CANDIDATE/);
  assert.match(s, /CANDIDATE_MAIN_CONFLICT/);
  assert.match(s, /j\.max_autonomy===true&&j\.paused!==true/);
  assert.match(s, /full-candidate-ci\.yml\/runs\?head_sha=\$CAND/);
  assert.match(s, /x\.c==="success"/);
  // Promotion is a fast-forward of main (never a force push) and comes last.
  // main is pushed with the owner token (main requires PRs); match the refspec.
  const promote = s.indexOf('"$CAND:refs/heads/main"');
  assert.ok(promote > s.indexOf('if [ "$MAX" != "true" ]') && promote > s.indexOf('if [ "$OK" != "success" ]'));
  assert.doesNotMatch(s, /push --force(?:\\s|$)|push -f /);
});

test('cloud bridge starts the full candidate suite and requires fresh review when candidate advances', async () => {
  const s = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  assert.match(s, /actions\/workflows\/full-candidate-ci\.yml\/dispatches/);
  assert.match(s, /TEACHER_APPROVAL_CANDIDATE_SHA_STALE/);
  assert.doesNotMatch(s, /git rebase/);
  assert.match(s, /"\$REMOTE_SHA" = "\$CANDIDATE_SHA"/);
});

test('legacy non-empty promotion stays blocked until independent proof is available', async () => {
  const s = await read('.github/workflows/mel-candidate-promotion.yml');
  const start = s.indexOf('if [ "$DELIVERY" = "LEGACY" ]; then');
  const end = s.indexOf('\n          else', start);
  assert.ok(start >= 0 && end > start);
  const block = s.slice(start, end);
  assert.match(block, /INDEPENDENT_PROMOTION_PROOF_REQUIRED/);
  assert.match(block, /exit 1/);
  assert.doesNotMatch(block, /git push|dispatch_release/);
  const run = spawnSync('bash', ['-c', `${block}\nelse\n  exit 42\nfi\necho UNREACHABLE`],
    { encoding: 'utf8', env: { ...process.env, DELIVERY: 'LEGACY' }, timeout: 5000 });
  assert.equal(run.status, 1, run.stderr);
  assert.match(run.stdout, /INDEPENDENT_PROMOTION_PROOF_REQUIRED/);
  assert.doesNotMatch(run.stdout, /UNREACHABLE/);
});

test('candidate publication uses atomic expected-head lease rather than unchecked branch push', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  assert.match(workflow, /git push --force-with-lease="refs\/heads\/\$CANDIDATE_BRANCH:\$CANDIDATE_SHA"/);
  assert.match(workflow, /REMOTE_SHA" = "\$CANDIDATE_SHA"/);
  assert.doesNotMatch(workflow, /\|\| git push origin "HEAD:\$CANDIDATE_BRANCH"/);
});

test('candidate CI dispatch refuses a branch advanced beyond the published SHA', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  assert.match(workflow, /DISPATCH_HEAD="\$\(git ls-remote origin/);
  assert.match(workflow, /"\$DISPATCH_HEAD" != "\$NEW_SHA"/);
  assert.match(workflow, /CANDIDATE_HEAD_MOVED_BEFORE_CI_DISPATCH/);
});

test('full candidate CI rejects promotion for a superseded candidate SHA', async () => {
  const workflow = await read('.github/workflows/full-candidate-ci.yml');
  assert.match(workflow, /EXPECTED_SHA:/);
  assert.match(workflow, /github\.sha/);
  assert.match(workflow, /CANDIDATE_CI_SHA_SUPERSEDED/);
  assert.match(workflow, /remote_sha" != "\$EXPECTED_SHA"/);
  assert.ok(workflow.indexOf('Verify tested SHA remains current candidate HEAD') < workflow.indexOf('Dispatch candidate promotion'));
});

test('candidate promotion shell parses without contacting GitHub or promoting', async () => {
  const workflow = await read('.github/workflows/mel-candidate-promotion.yml');
  const marker = '        run: |\n';
  const start = workflow.indexOf(marker);
  assert.ok(start >= 0);
  const body = workflow.slice(start + marker.length).split('\n').map(line => line.replace(/^          /, '')).join('\n');
  const result = spawnSync('bash', ['-n'], { input: body, encoding: 'utf8', timeout: 5000 });
  assert.equal(result.status, 0, result.stderr);
});

test('all candidate reconciliation writes carry the originally fetched candidate SHA as a lease', async () => {
  const workflow = await read('.github/workflows/mel-candidate-promotion.yml');
  assert.match(workflow, /--force-with-lease="refs\/heads\/\$CANDIDATE:\$CAND" origin "\$MAIN:refs\/heads\/\$CANDIDATE"/);
  assert.equal((workflow.match(/--force-with-lease="refs\/heads\/\$CANDIDATE:\$CAND" origin "HEAD:refs\/heads\/\$CANDIDATE"/g) || []).length, 1);
  assert.doesNotMatch(workflow, /git push origin "(?:HEAD|\$MAIN):refs\/heads\/\$CANDIDATE"/);
});

test('candidate CI dispatch rejects GitHub errors rather than falsely reporting a successful launch', async () => {
  const workflow = await read('.github/workflows/mel-candidate-promotion.yml');
  const start = workflow.indexOf('dispatch_ci() {');
  const end = workflow.indexOf('if [ "$MAIN" = "$CAND" ]', start);
  const snippet = workflow.slice(start, end);
  assert.match(snippet, /--fail-with-body/);
  assert.match(snippet, /FULL_CANDIDATE_CI_DISPATCH_FAILED/);
  assert.match(snippet, /FULL_CANDIDATE_CI_DISPATCH_UNACKNOWLEDGED/);
  assert.match(snippet, /\[ "\$code" != "204" \]/);
  assert.doesNotMatch(snippet, /\|\| true/);
});

test('production release dispatch must acknowledge both candidate promotion paths', async () => {
  const workflow = await read('.github/workflows/mel-candidate-promotion.yml');
  const helper = workflow.slice(workflow.indexOf('dispatch_release() {'),workflow.indexOf('if [ "$MAIN" = "$CAND" ]'));
  assert.match(helper, /--fail-with-body/);
  assert.match(helper, /PRODUCTION_RELEASE_DISPATCH_FAILED/);
  assert.match(helper, /PRODUCTION_RELEASE_DISPATCH_UNACKNOWLEDGED/);
  assert.match(helper, /\[ "\$code" != "204" \]/);
  assert.equal((workflow.match(/^\s*dispatch_release$/gm)||[]).length,2);
  assert.doesNotMatch(workflow,/PRODUCTION_RELEASE_DISPATCH http=\$code/);
});

test('Bridge permits only nonoverlapping descendant SHA rebase before mandatory full tests', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  assert.match(workflow,/git merge-base --is-ancestor "\$CANDIDATE_SHA" "\$HEAD_SHA"/);
  assert.match(workflow,/git --literal-pathspecs diff --quiet "\$CANDIDATE_SHA" "\$HEAD_SHA" -- "\$\{APPROVED_PATHS\[@\]\}"/);
  assert.match(workflow,/TEACHER_APPROVAL_CANDIDATE_SHA_STALE_OVERLAPPING_FILES/);
  assert.match(workflow,/APPROVED_SNAPSHOT_SHA=\$CANDIDATE_SHA/);
  assert.match(workflow,/CANDIDATE_SHA=\$HEAD_SHA/);
  assert.ok(workflow.indexOf('CANDIDATE_DISJOINT_REBASE') < workflow.indexOf('- name: Run exact bounded requested tests'));
});

test('Bridge file-list validation failure cannot be swallowed by shell process substitution', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  const snippet = workflow.slice(workflow.indexOf('CANDIDATE_SHA_STALE_NON_ANCESTOR'),workflow.indexOf('CANDIDATE_DISJOINT_REBASE'));
  assert.match(snippet,/node - > "\$RUNNER_TEMP\/mel-approved-paths\.bin" <<'NODE'/);
  assert.match(snippet,/mapfile -d '' -t APPROVED_PATHS < "\$RUNNER_TEMP\/mel-approved-paths\.bin"/);
  assert.doesNotMatch(snippet,/mapfile[^\n]*< <\(node/);
  assert.match(snippet,/process\.exit\(2\)/);
});

test('GEN2-42 obtains complete candidate ancestry before disjoint approved SHA reconciliation', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  const section = workflow.slice(workflow.indexOf('- name: Checkout exact approved candidate'),workflow.indexOf('- name: Apply bounded approved files'));
  assert.match(section,/git fetch origin "\$CANDIDATE_BRANCH"/);
  assert.doesNotMatch(section,/git fetch origin "\$CANDIDATE_BRANCH" --depth=/);
  assert.match(section,/git merge-base --is-ancestor "\$CANDIDATE_SHA" "\$HEAD_SHA"/);
});

test('candidate hygiene failure reporting never reads NO_CHANGES before initialization', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  const section = workflow.slice(workflow.indexOf('- name: Commit and push exact candidate change'),workflow.indexOf('- name: Report cloud bridge result'));
  assert.ok(section.indexOf('NO_CHANGES=false') < section.indexOf('HYGIENE_OUTPUT='));
  assert.ok(section.indexOf('NO_CHANGES=false') < section.indexOf('echo "no_changes=$NO_CHANGES"'));
});

test('Bridge conflict detection treats approved paths literally, never as Git magic pathspecs', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  assert.match(workflow,/git --literal-pathspecs diff --quiet/);
  assert.doesNotMatch(workflow,/if ! git diff --quiet "\$CANDIDATE_SHA"/);
});

test('Bridge file writes reject parent path segments, not safe filenames containing double dots', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  const apply = workflow.slice(workflow.indexOf('- name: Apply bounded approved files'),workflow.indexOf('- name: Run exact bounded requested tests'));
  assert.match(apply,/rel\.split\('\/'\)\.includes\('\.\.'\)/);
  assert.doesNotMatch(apply,/rel\.includes\('\.\.'\)/);
});

test('Bridge overlap validation and apply share segment-level parent traversal policy', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  const checkout = workflow.slice(workflow.indexOf('- name: Checkout exact approved candidate'),workflow.indexOf('- name: Apply bounded approved files'));
  const apply = workflow.slice(workflow.indexOf('- name: Apply bounded approved files'),workflow.indexOf('- name: Run exact bounded requested tests'));
  assert.match(checkout,/path\.split\('\/'\)\.includes\('\.\.'\)/);
  assert.doesNotMatch(checkout,/path\.includes\('\.\.'\)/);
  assert.match(apply,/rel\.split\('\/'\)\.includes\('\.\.'\)/);
});

test('successful GEN2-42 candidate CI dispatch publishes candidate_ready before D1 result reporting', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  const success = workflow.slice(workflow.indexOf('if [ "$code" != "204" ]; then'), workflow.indexOf('- name: Report cloud bridge result to production D1'));
  assert.match(success,/echo "candidate_ready=false" >> "\$GITHUB_OUTPUT"/);
  assert.match(success,/^\s*echo "candidate_ready=true" >> "\$GITHUB_OUTPUT"/m);
  const successPosition = success.lastIndexOf('echo "candidate_ready=true"');
  assert.ok(successPosition > success.indexOf('exit 0'));
  assert.match(workflow,/CANDIDATE_READY: \$\{\{ steps\.commit\.outputs\.candidate_ready \}\}/);
});

test('Bridge reporting preserves commit-stage repair diagnostics ahead of green tests', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  const report = workflow.slice(workflow.indexOf('- name: Report cloud bridge result to production D1'),workflow.indexOf('- name: Persist claimed bridge failure before exit'));
  assert.match(report,/base\.status==='REPAIR_REQUIRED' \|\| !testsPassed/);
  assert.match(report,/commitOk && candidateReady/);
  assert.doesNotMatch(report,/: 'FAILED';/);
});

test('approved rebase inspection never stages its temporary file with candidate code', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  assert.match(workflow,/node - > "\$RUNNER_TEMP\/mel-approved-paths\.bin"/);
  assert.match(workflow,/mapfile -d '' -t APPROVED_PATHS < "\$RUNNER_TEMP\/mel-approved-paths\.bin"/);
  assert.doesNotMatch(workflow,/node - > approved-paths\.bin/);
});

test('GEN2-42 stages only Teacher-approved paths and never generated test outputs', async () => {
  const workflow = await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  const commit=workflow.slice(workflow.indexOf('- name: Commit and push exact candidate change'),workflow.indexOf('- name: Report cloud bridge result'));
  assert.match(commit,/git --literal-pathspecs add -- "\$\{STAGE_PATHS\[@\]\}"/);
  assert.match(commit,/job\.files_json/);
  assert.doesNotMatch(commit,/git add --all/);
});

test('approved-file staging rejects ambiguous dot or backslash path segments', async () => {
 const workflow=await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
 const stage=workflow.slice(workflow.indexOf('mel-stage-paths.bin'),workflow.indexOf('HYGIENE_OUTPUT='));
 assert.match(stage,/p\.includes\('\\\\'\)/);
 assert.match(stage,/p\.split\('\/'\)\.includes\('\.'\)/);
 assert.match(stage,/git --literal-pathspecs add/);
});

test('exact approved staging rejects raw backslash paths instead of normalizing them', async () => {
 const workflow=await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
 const stage=workflow.slice(workflow.indexOf('mel-stage-paths.bin'),workflow.indexOf('HYGIENE_OUTPUT='));
 assert.match(stage,/const p=String\(item\?\.path\|\|''\);/);
 assert.doesNotMatch(stage,/const p=String\(item\?\.path\|\|''\)\.replace/);
 assert.match(stage,/p\.includes\('\\\\'\)/);
});

test('Bridge follow-up tick dispatch JSON remains outside the git worktree', async () => {
  const workflow=await read('.github/workflows/gen2-42-apply-ready-bridge.yml');
  const followup=workflow.slice(workflow.indexOf('- name: Continue autonomy after persisted bridge result'),workflow.indexOf('- name: Upload sanitized apply evidence'));
  assert.match(followup,/\$RUNNER_TEMP\/mel-autonomy-next-dispatch\.json/);
  assert.doesNotMatch(followup,/> autonomy-next-dispatch\.json/);
});

test('a 422 from the release wrapper uses existing protected exact-SHA dispatcher without bypassing owner stop', async () => {
  const source = await read('.github/workflows/mel-candidate-promotion.yml');
  const helper = source.slice(source.indexOf('dispatch_release() {'),source.indexOf('# Recheck owner control at the last possible point'));
  assert.match(helper, /--fail-with-body/);
  assert.match(helper, /\[ "\$code" = "422" \]/);
  assert.match(helper, /RELEASE_WRAPPER_DISPATCH_422_SAFE_FALLBACK_TO_PROTECTED_DISPATCHER/);
  assert.ok(helper.indexOf('owner_max_still_authorizes_promotion') < helper.indexOf('node scripts/mel-autonomous-release-dispatch.mjs'));
  assert.match(helper, /MEL_REQUIRE_PROTECTED_REFS=true MEL_RELEASE_BATCH_WINDOW_MS=0 GH_TOKEN="\$GH_TOKEN"/);
  assert.match(helper, /\[ "\$curl_exit" -ne 0 \]/);
  assert.match(helper, /\[ "\$code" != "204" \]/);
  assert.doesNotMatch(helper, /\|\| true/);
});

test('candidate sync does not dispatch duplicate active exact-SHA qualifications',async()=>{
 const s=await read('.github/workflows/candidate-fast-forward.yml');
 assert.match(s,/head_sha=\$candidate_sha/);
 assert.match(s,/branch=candidate%2Fmel-clean-autonomy/);
 assert.match(s,/CANDIDATE_FULL_CI_ALREADY_ACTIVE/);
 assert.match(s,/CANDIDATE_CI_SUPERSEDED/);
 assert.ok(s.indexOf('CANDIDATE_CI_SUPERSEDED')<s.indexOf('CANDIDATE_FULL_CI_ALREADY_ACTIVE'));
 assert.ok(s.indexOf('CANDIDATE_FULL_CI_ALREADY_ACTIVE')<s.indexOf('full-candidate-ci.yml/dispatches'));
 assert.match(s,/CANDIDATE_FULL_CI_DISPATCH_FAILED/);
});
test('successful full evidence is retained but identical main skips a second promotion request',async()=>{
 const s=await read('.github/workflows/full-candidate-ci.yml');
 const p=await read('.github/workflows/mel-candidate-promotion.yml');
 assert.match(s,/run: npm ci/);
 assert.match(s,/npm test 2>&1/);
 assert.match(s,/name: founder-mission-test-evidence/);
 assert.match(s,/run: node scripts\/runtime-security-gate.mjs/);
 assert.match(s,/CANDIDATE_ALREADY_ON_MAIN/);
 assert.match(s,/if: steps\.promotion_guard\.outputs\.needed == 'true'/);
 assert.match(s,/MAIN_SHA_UNAVAILABLE/);
 assert.match(p,/workflow_run:\n    workflows: \[full-candidate-ci\]\n    branches: \[candidate\/mel-clean-autonomy\]/);
 assert.match(p,/if \[ "\$MAIN" = "\$CAND" \]; then echo "IN_SYNC/);
});

test('candidate sync coalesces automatic main pushes and only reuses current successful proof artifacts',async()=>{
 const s=await read('.github/workflows/candidate-fast-forward.yml');
 assert.match(s,/name: Coalesce successive main pushes\n        if: github\.event_name == 'push'\n        run: node scripts\/ci\/candidate-sync-coalescence\.mjs/);
 assert.ok(s.indexOf('run: node scripts/ci/candidate-sync-coalescence.mjs')<s.indexOf('git fetch --quiet origin main'));
 assert.match(s,/cancel-in-progress: false/);
 assert.match(s,/\.head_sha==\$sha and \.status=="completed" and \.conclusion=="success"/);
 assert.match(s,/\.expired==false and \.size_in_bytes>0/);
 assert.match(s,/index\("founder-mission-test-evidence"\)!=null and index\("runtime-supply-chain-attestation"\)!=null/);
 assert.ok(s.indexOf('CANDIDATE_FULL_CI_ALREADY_ACTIVE')<s.indexOf('CANDIDATE_FULL_CI_ALREADY_VERIFIED'));
 assert.ok(s.indexOf('CANDIDATE_FULL_CI_ALREADY_VERIFIED')<s.indexOf('full-candidate-ci.yml/dispatches'));
 assert.match(s,/git push origin origin\/main:refs\/heads\/candidate\/mel-clean-autonomy/);
 assert.doesNotMatch(s,/git push [^\n]*--force/);
});

test('already synchronized full candidate skips the extra promotion runner, but ambiguous refs retain the original guard',async()=>{
 const s=await read('.github/workflows/full-candidate-ci.yml');
 const full=s.slice(s.indexOf('  full-suite:'),s.indexOf('  request-promotion:'));
 const request=s.slice(s.indexOf('  request-promotion:'));
 const preflight=full.slice(full.indexOf('      - name: Avoid a promotion runner'),full.indexOf('      - name: Upload test report on failure'));
 assert.match(full,/promotion_needed: \$\{\{ steps\.promotion_preflight\.outputs\.needed \}\}/);
 assert.match(preflight,/needed=true/);
 assert.match(preflight,/git ls-remote --refs origin refs\/heads\/main refs\/heads\/candidate\/mel-clean-autonomy/);
 assert.match(preflight,/\[\[ "\$main_sha" == "\$EXPECTED_SHA" && "\$candidate_sha" == "\$EXPECTED_SHA" \]\]/);
 assert.equal((preflight.match(/needed=false/g)||[]).length,1);
 assert.ok(preflight.indexOf('needed=false')>preflight.indexOf('&& "$candidate_sha" == "$EXPECTED_SHA"'));
 assert.doesNotMatch(preflight,/curl|git push|actions:\s*write/);
 assert.match(request,/needs: full-suite\n    if: github\.ref == 'refs\/heads\/candidate\/mel-clean-autonomy' && needs\.full-suite\.outputs\.promotion_needed != 'false'/);
 assert.match(request,/actions: write/);
 assert.match(request,/CANDIDATE_CI_SHA_SUPERSEDED/);
 assert.match(request,/MAIN_SHA_UNAVAILABLE/);
 assert.match(request,/if: steps\.promotion_guard\.outputs\.needed == 'true'/);
 assert.match(request,/mel-candidate-promotion\.yml\/dispatches/);
 assert.ok(full.indexOf('Runtime dependency security gate')<full.indexOf('id: promotion_preflight'));
 assert.match(s,/permissions:\n  contents: read/);
});

test('candidate sync recovers missing dispatch on equal refs without repeated failed automatic qualifications',async()=>{
 const s=await read('.github/workflows/candidate-fast-forward.yml');
 assert.match(s,/if \[ "\$main_sha" = "\$current_candidate_sha" \]; then\n            candidate_sha="\$main_sha"\n            already_equal=true/);
 assert.match(s,/jq -e '\.workflow_runs \| type == "array"'/);
 assert.match(s,/if \[ "\$already_equal" = true \] && \[ "\$GITHUB_EVENT_NAME" != workflow_dispatch \] && \[ "\$attempted" -gt 0 \]; then/);
 assert.ok(s.indexOf('CANDIDATE_FULL_CI_ALREADY_ACTIVE')<s.indexOf('CANDIDATE_FULL_CI_PREVIOUSLY_ATTEMPTED'));
 assert.ok(s.indexOf('CANDIDATE_FULL_CI_ALREADY_VERIFIED')<s.indexOf('CANDIDATE_FULL_CI_PREVIOUSLY_ATTEMPTED'));
 assert.ok(s.indexOf('CANDIDATE_FULL_CI_PREVIOUSLY_ATTEMPTED')<s.indexOf('full-candidate-ci.yml/dispatches'));
 assert.equal((s.match(/git push origin origin\/main:refs\/heads\/candidate\/mel-clean-autonomy/g)||[]).length,1);
 assert.equal((s.match(/full-candidate-ci\.yml\/dispatches/g)||[]).length,1);
 assert.equal((s.match(/git ls-remote origin refs\/heads\/candidate\/mel-clean-autonomy/g)||[]).length,2);
 assert.ok(s.lastIndexOf('CANDIDATE_CI_SUPERSEDED')<s.indexOf('full-candidate-ci.yml/dispatches'));
 assert.match(s,/Candidate already contains main and has its own commits\."\n            exit 0/);
});

test('concurrent candidate synchronization only accepts an exact live two-ref readback', async () => {
  const workflow = await read('.github/workflows/mel-candidate-promotion.yml');
  const start = workflow.indexOf('if git merge-base --is-ancestor "$CAND" "$MAIN"; then');
  const end = workflow.indexOf('if ! git merge-base --is-ancestor "$MAIN" "$CAND"; then',start);
  assert.ok(start>=0&&end>start);
  const block=workflow.slice(start,end).split('\n').map(l=>l.trimStart()).join('\n');
  const main='a'.repeat(40), candidate='b'.repeat(40), newer='c'.repeat(40);
  const run=(push,readback,readFail=false)=>spawnSync('bash',['-c',
    'set -euo pipefail\n'+
    'git(){ case "$1" in merge-base) return 0;; push) echo PUSH_ATTEMPT; return "$MOCK_PUSH";; ls-remote) [ "$MOCK_READ_FAIL" = 0 ] || return 1; printf "%s\\n" "$MOCK_REFS";; *) return 99;; esac; }\n'+block
  ],{encoding:'utf8',env:{...process.env,MAIN:main,CAND:candidate,CANDIDATE:'candidate/mel-clean-autonomy',MOCK_PUSH:String(push),MOCK_REFS:readback,MOCK_READ_FAIL:readFail?'1':'0',GITHUB_EVENT_NAME:'workflow_dispatch',GITHUB_ACTOR:'owner'},timeout:5000});
  const refs=(m,c)=>m+'\trefs/heads/main\n'+c+'\trefs/heads/candidate/mel-clean-autonomy';
  const success=run(0,'');
  assert.equal(success.status,0,success.stderr);assert.match(success.stdout,/CANDIDATE_FAST_FORWARDED_TO_MAIN/);
  const concurrent=run(1,refs(main,main));
  assert.equal(concurrent.status,0,concurrent.stderr);assert.match(concurrent.stdout,/CANDIDATE_FAST_FORWARD_ALREADY_APPLIED/);
  for(const [readback,readFail] of [[refs(main,candidate),false],[refs(newer,newer),false],[refs(main,newer),false],['',false],[refs(main,main)+'\n'+main+'\trefs/heads/main',false],[refs(main,main),true]]){
    const failure=run(1,readback,readFail);
    assert.equal(failure.status,1,failure.stdout+failure.stderr);
    assert.doesNotMatch(failure.stdout,/CANDIDATE_FAST_FORWARD_ALREADY_APPLIED/);
    assert.equal((failure.stdout.match(/PUSH_ATTEMPT/g)||[]).length,1);
  }
  assert.equal((concurrent.stdout.match(/PUSH_ATTEMPT/g)||[]).length,1);
  assert.doesNotMatch(block,/dispatch_ci|dispatch_release|refs\/heads\/main"\s*$/m);
});

test('automatic promotion yields only to a fresh exact canonical main synchronizer, retaining fallback',async()=>{
 const workflow=await read('.github/workflows/mel-candidate-promotion.yml');
 const start=workflow.indexOf('if git merge-base --is-ancestor "$CAND" "$MAIN"; then');
 const end=workflow.indexOf('if ! git merge-base --is-ancestor "$MAIN" "$CAND"; then',start);
 const block=workflow.slice(start,end).split('\n').map(l=>l.trimStart()).join('\n');
 const main='a'.repeat(40),candidate='b'.repeat(40),repository='adrienlopezcarreras-pixel/meliturgos-cloudflare',repo={full_name:repository};
 const row={head_sha:main,head_branch:'main',event:'push',path:'.github/workflows/candidate-fast-forward.yml',repository:repo,head_repository:repo,status:'in_progress',created_at:new Date(Date.now()-10000).toISOString().replace(/\.\d{3}Z$/,'Z')};
 const page=(r=row)=>({total_count:1,workflow_runs:[r]});
 const run=(data,{event='workflow_dispatch',actor='github-actions[bot]',apiFail=false}={})=>spawnSync('bash',['-c',
  'set -euo pipefail\n'+
  'gh(){ [ "$MOCK_FAIL" = 0 ] || return 1; printf "%s\\n" "$MOCK_RUNS"; }\n'+
  'git(){ case "$1" in merge-base) return 0;; push) echo PUSH_ATTEMPT; return 0;; *) return 99;; esac; }\n'+block
 ],{encoding:'utf8',env:{...process.env,MAIN:main,CAND:candidate,CANDIDATE:'candidate/mel-clean-autonomy',GITHUB_REPOSITORY:repository,GITHUB_EVENT_NAME:event,GITHUB_ACTOR:actor,MOCK_RUNS:JSON.stringify(data),MOCK_FAIL:apiFail?'1':'0'},timeout:5000});
 for(const event of ['workflow_dispatch','workflow_run','schedule']){
  const r=run(page(),{event});
  assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/CANDIDATE_SYNC_DEFERRED_TO_ACTIVE_MAIN_RUN/);assert.doesNotMatch(r.stdout,/PUSH_ATTEMPT/);
 }
 for(const [data,opts] of [[page(),{actor:'owner'}],[page(),{apiFail:true}],[page({...row,head_sha:candidate}),{}],[page({...row,status:'completed'}),{}],[page({...row,created_at:'2020-01-01T00:00:00Z'}),{}],[page({...row,repository:{full_name:'foreign/repo'}}),{}],[{total_count:2,workflow_runs:[row]},{}],[{total_count:0,workflow_runs:[]},{}]]){
  const r=run(data,opts);assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/PUSH_ATTEMPT/);assert.doesNotMatch(r.stdout,/CANDIDATE_SYNC_DEFERRED/);
 }
});


test('promotion coalesces only an exact fresh consolidated main-push run and preserves dispatch fallback',async()=>{
 const workflow=await read('.github/workflows/mel-candidate-promotion.yml');
 const start=workflow.indexOf('dispatch_release() {'),end=workflow.indexOf('# Recheck owner control at the last possible point',start);
 assert.ok(start>=0&&end>start);
 const block=workflow.slice(start,end).split('\n').map(l=>l.trimStart()).join('\n');
 const sha='a'.repeat(40),other='b'.repeat(40),repository='adrienlopezcarreras-pixel/meliturgos-cloudflare',repo={full_name:repository};
 const row={head_sha:sha,head_branch:'main',event:'push',path:'.github/workflows/candidate-fast-forward.yml',repository:repo,head_repository:repo,actor:{login:'adrienlopezcarreras-pixel'},status:'in_progress',created_at:new Date(Date.now()-10000).toISOString().replace(/\.\d{3}Z$/,'Z')};
 const page=(r=row)=>({total_count:1,workflow_runs:[r]});
 const run=(data,{live=sha,apiFail=false}={})=>spawnSync('bash',['-c',
  'set -euo pipefail\n'+
  'git(){ printf "%s\\trefs/heads/main\\n" "$MOCK_LIVE"; }\n'+
  'gh(){ [ "$MOCK_FAIL" = 0 ] || return 1; printf "%s\\n" "$MOCK_RUNS"; }\n'+
  'curl(){ printf 204; }\n'+block+'\ndispatch_release\n'
 ],{encoding:'utf8',env:{...process.env,CAND:sha,GITHUB_REPOSITORY:repository,GH_TOKEN:'fixture',RUNNER_TEMP:'/tmp',MOCK_LIVE:live,MOCK_FAIL:apiFail?'1':'0',MOCK_RUNS:JSON.stringify(data)},timeout:5000});
 for(const status of ['queued','in_progress','pending','requested','waiting']){
  const r=run(page({...row,status}));assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/PRODUCTION_RELEASE_DEFERRED_TO_ACTIVE_MAIN_PUSH/);assert.doesNotMatch(r.stdout,/PRODUCTION_RELEASE_DISPATCH_ACKNOWLEDGED/);
 }
 for(const [data,opts] of [[page(),{apiFail:true}],[page({...row,head_sha:other}),{}],[page({...row,status:'completed'}),{}],[page({...row,event:'workflow_dispatch'}),{}],[page({...row,actor:{login:'foreign-actor'}}),{}],[page({...row,actor:null}),{}],[page({...row,path:'.github/workflows/other.yml'}),{}],[page({...row,head_repository:{full_name:'foreign/repo'}}),{}],[page({...row,created_at:'2020-01-01T00:00:00Z'}),{}],[{total_count:2,workflow_runs:[row]},{}],[{total_count:0,workflow_runs:[]},{}]]){
  const r=run(data,opts);assert.equal(r.status,0,r.stderr);assert.match(r.stdout,/PRODUCTION_RELEASE_DISPATCH_ACKNOWLEDGED http=204/);assert.doesNotMatch(r.stdout,/PRODUCTION_RELEASE_DEFERRED/);
 }
 const stale=run(page(),{live:other});
 assert.equal(stale.status,1,stale.stderr);assert.match(stale.stderr,/PROMOTED_SHA_NO_LONGER_MAIN/);
 assert.doesNotMatch(stale.stdout,/PRODUCTION_RELEASE_DISPATCH_ACKNOWLEDGED/);
 assert.match(block,/expected_main_sha/);
 assert.match(block,/MEL_EXPECTED_MAIN_SHA="\$CAND"/);
 assert.ok(block.indexOf('PRODUCTION_RELEASE_DEFERRED_TO_ACTIVE_MAIN_PUSH')<block.indexOf('/dispatches'));
});
