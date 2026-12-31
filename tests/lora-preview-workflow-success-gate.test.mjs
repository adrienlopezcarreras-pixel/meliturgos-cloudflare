import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { assessLoraPreviewWorkflowRun, EXPECTED_PREVIEW_BRANCH } from '../scripts/check-lora-preview-workflow-run.mjs';

const sha='a'.repeat(40);
const repository={full_name:'adrienlopezcarreras-pixel/meliturgos-cloudflare'};
const evidence=(...runs)=>({total_count:runs.length, workflow_runs:runs});
const success=(changes={})=>({
  id: 10, name:'deploy-candidate-preview', head_sha:sha,
  repository, head_repository:repository,
  path:'.github/workflows/deploy-candidate-preview.yml',
  display_title:'deploy-candidate-preview',
  head_branch:'candidate/mel-clean-autonomy', event:'push',
  updated_at:'2026-12-30T12:00:00Z',
  status:'completed', conclusion:'success', ...changes,
});

test('only a successful full preview on the canonical branch proves the exact SHA',()=>{
  assert.equal(EXPECTED_PREVIEW_BRANCH,'candidate/mel-clean-autonomy');
  for (const event of ['push','workflow_dispatch']) {
    const result=assessLoraPreviewWorkflowRun(evidence(success({event})),sha);
    assert.deepEqual(result,{ok:true,code:'LORA_PREVIEW_WORKFLOW_SUCCESS_VERIFIED',run_id:10,sha});
  }
  const failed=success({conclusion:'failure'});
  const recovered=success({id:11,updated_at:'2026-12-30T12:10:00Z'});
  for (const rows of [[failed,recovered],[recovered,failed]]) {
    assert.equal(assessLoraPreviewWorkflowRun(evidence(...rows),sha).ok,true);
  }
});
test('a late failed or in-progress preview cannot be masked by an earlier success',()=>{
  for(const newer of [
    success({id:11,conclusion:'failure'}),
    success({id:11,status:'in_progress',conclusion:null}),
    success({id:11,conclusion:'cancelled'}),
  ]){
    const result=assessLoraPreviewWorkflowRun(evidence(success(),newer),sha);
    assert.equal(result.ok,false);
    assert.equal(result.code,
      newer.status==='completed'
        ? 'LORA_PREVIEW_WORKFLOW_TERMINAL_FAILURE'
        : 'LORA_PREVIEW_WORKFLOW_NOT_SUCCESSFUL');
    assert.equal(result.run_id,11);
  }
});
test('registry maintenance cannot authorize the benchmark or reveal a previous success',()=>{
  const maintenance=success({id:11,event:'workflow_dispatch',display_title:'preview-registry-maintenance',
    updated_at:'2026-12-30T12:10:00Z'});
  for(const body of [evidence(maintenance),evidence(success(),maintenance)]) {
    assert.equal(assessLoraPreviewWorkflowRun(body,sha).code,'LORA_PREVIEW_WORKFLOW_EVIDENCE_INVALID');
  }
  const full=success({id:12,updated_at:'2026-12-30T12:20:00Z'});
  assert.equal(assessLoraPreviewWorkflowRun(evidence(maintenance,full),sha).ok,true);
});
test('partial pages, duplicate IDs and ambiguous retry order fail closed',()=>{
  for(const body of [
    {workflow_runs:[success()]},
    {...evidence(success()),total_count:2},
    evidence(success(),success({conclusion:'failure'})),
    evidence(success(),success({id:11})),
    evidence(success(),success({id:9,run_attempt:2,conclusion:'failure',updated_at:'2026-12-30T12:05:00Z'})),
  ]) assert.equal(assessLoraPreviewWorkflowRun(body,sha).code,'LORA_PREVIEW_WORKFLOW_EVIDENCE_INVALID');
  const activeRetry=success({id:9,run_attempt:2,status:'in_progress',conclusion:null});
  assert.deepEqual(assessLoraPreviewWorkflowRun(evidence(success(),activeRetry),sha),
    {ok:false,code:'LORA_PREVIEW_WORKFLOW_NOT_SUCCESSFUL',run_id:9});
  assert.equal(assessLoraPreviewWorkflowRun(evidence(),sha).code,'LORA_PREVIEW_WORKFLOW_NOT_FOUND');
});
test('rejects wrong branch, event, SHA, missing proof and malformed API payload',()=>{
  for(const changes of [
    {head_sha:'b'.repeat(40)}, {head_branch:'main'},
    {head_branch:'reconcile/mel-candidate-20261014'}, {event:'pull_request'},
    {name:'deploy-cloudflare-release'}, {display_title:undefined}, {display_title:'other'},
    {path:'.github/workflows/other.yml'}, {repository:{full_name:'fork/other'}},
    {head_repository:{full_name:'fork/other'}}, {head_repository:null},
    {id:0}, {id:'11'}, {updated_at:undefined}, {updated_at:'invalid'}, {updated_at:'2099'},
    {status:undefined}, {conclusion:null}, {status:'queued',conclusion:'success'},
  ]) {
    const row=success({id:11,updated_at:'2026-12-30T12:10:00Z',...changes});
    for (const body of [evidence(row),evidence(success(),row)]) {
      assert.equal(assessLoraPreviewWorkflowRun(body,sha).code,'LORA_PREVIEW_WORKFLOW_EVIDENCE_INVALID');
    }
  }
  assert.equal(assessLoraPreviewWorkflowRun({},sha).code,'LORA_PREVIEW_WORKFLOW_EVIDENCE_INVALID');
  for (const bad of ['garbage',[sha]]) {
    assert.equal(assessLoraPreviewWorkflowRun(evidence(success()),bad).code,'LORA_PREVIEW_EXPECTED_SHA_INVALID');
  }
});
test('invalid input still produces a bounded machine-readable failure for both jobs',()=>{
  const result=spawnSync(process.execPath,[
    'scripts/check-lora-preview-workflow-run.mjs','scripts/check-lora-preview-version.mjs',sha,
  ],{encoding:'utf8'});
  assert.equal(result.status,2);
  assert.deepEqual(JSON.parse(result.stdout),{ok:false,code:'LORA_PREVIEW_WORKFLOW_PROOF_READ_FAILED'});
  assert.equal(result.stderr,'');
});
const endpoint='https://api.github.com/repos/${GITHUB_REPOSITORY}/actions/workflows/deploy-candidate-preview.yml/runs?head_sha=${PREVIEW_EXPECTED_SHA}&branch=candidate%2Fmel-clean-autonomy&per_page=100';
test('collection requires an isolated, read-only exact SHA proof before any preview credentials',()=>{
  const source=readFileSync('.github/workflows/lora-kaggle-free-collect.yml','utf8');
  const before=source.indexOf('\n  preview-proof:\n');
  const collect=source.indexOf('\n  collect:\n');
  assert.ok(before>0 && collect>before);
  const proof=source.slice(before,collect);
  assert.match(source.slice(collect),/^\n  collect:\n    needs: preview-proof\n/);
  assert.doesNotMatch(source.slice(collect,source.indexOf('    steps:',collect)),/^    if:/m);
  assert.match(source.slice(collect),/^    environment: preview$/m);
  assert.doesNotMatch(proof,/secrets\b|\benvironment:|\bpermissions:|continue-on-error|\bwrite\b|\bKAGGLE_API_TOKEN\b/);
  assert.match(proof,/ref: \$\{\{ github\.sha \}\}/);
  assert.match(proof,/persist-credentials: false/);
  assert.match(proof,/GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
  assert.match(proof,/PREVIEW_EXPECTED_SHA: \$\{\{ github\.sha \}\}/);
  assert.ok(proof.includes(endpoint));
  assert.match(proof,/if node scripts\/check-lora-preview-workflow-run\.mjs "\$RUNNER_TEMP\/runs\.json" "\$PREVIEW_EXPECTED_SHA"/);
  assert.match(proof,/\*\).*exit 1/);
  assert.match(proof,/LORA_PREVIEW_EXACT_SHA_TIMEOUT"\s+exit 1/);
});
test('collector requires completed GitHub preview proof before checking Worker deployed SHA',()=>{
  const source=readFileSync('.github/workflows/lora-kaggle-free-collect.yml','utf8');
  const from=source.indexOf('- name: Wait for isolated preview exact collector SHA');
  const until=source.indexOf('- name: Benchmark exact Kaggle adapter',from);
  const section=source.slice(from,until);
  assert.match(source,/permissions:\n  contents: read\n  actions: read/);
  assert.match(section,/GITHUB_TOKEN: \$\{\{ github\.token \}\}/);
  assert.ok(section.includes(endpoint));
  assert.match(section,/LORA_PREVIEW_WORKFLOW_EVIDENCE_INVALID"\s+exit 1/);
  assert.match(section,/check-lora-preview-workflow-run\.mjs/);
  assert.match(section,/check-lora-preview-version\.mjs/);
  assert.ok(section.indexOf('check-lora-preview-workflow-run.mjs')<section.indexOf('check-lora-preview-version.mjs'));
  assert.match(section,/LORA_PREVIEW_WORKFLOW_API_AUTH_OR_SCOPE_FAILED/);
  assert.match(section,/LORA_PREVIEW_EXACT_SHA_TIMEOUT/);
  assert.match(section,/LORA_PREVIEW_WORKFLOW_TERMINAL_FAILURE/);
  assert.match(section,/LORA_PREVIEW_TERMINAL_FAILURE/);
});
