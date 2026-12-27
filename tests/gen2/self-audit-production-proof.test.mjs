import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const workflow = fs.readFileSync('.github/workflows/mel-self-audit-production-proof.yml','utf8');
const router = fs.readFileSync('src/router.js','utf8');
const capability = fs.readFileSync('src/capabilities/self-audit-capability.js','utf8');
const security = fs.readFileSync('src/core/security.js','utf8');
const downstream = fs.readFileSync('.github/workflows/release-downstream-proof-decoupled.yml','utf8');
const deploy = fs.readFileSync('.github/workflows/deploy-cloudflare-release.yml','utf8');

test('self-audit production proof runs only after a successful production release', () => {
  assert.match(workflow, /workflows:\s*\["deploy-cloudflare-release"\]/);
  assert.match(workflow, /github\.event\.workflow_run\.conclusion == 'success'/);
  assert.match(workflow, /github\.event\.workflow_run\.head_sha/);
  assert.match(workflow, /deployed_sha/);
});

test('self-audit proof can be rerun for one exact deployed SHA and retries bootstrap propagation', () => {
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /expected_sha:/);
  assert.match(workflow, /github\.event_name == 'workflow_dispatch'/);
  assert.match(workflow, /Self-audit run propagation attempt/);
  assert.match(workflow, /Self-audit status propagation attempt/);
  assert.match(workflow, /RUN_READY/);
  assert.match(workflow, /STATUS_READY/);
});

test('release smoke exposes self-audit proof surface but caps it to HEARTBEAT', () => {
  assert.match(router, /"self\.audit\.status"/);
  assert.match(router, /"self\.audit\.run"/);
  assert.match(capability, /SELF_AUDIT_RELEASE_SMOKE_HEARTBEAT_ONLY/);
  assert.match(capability, /repairEnabled:\s*context\?\.releaseSmoke !== true/);
  assert.match(workflow, /"level":"HEARTBEAT"/);
  assert.match(workflow, /SELF_AUDIT_RELEASE_PROOF_MUTATION_NOT_DISABLED/);
});

test('production proof requires durable D1 state and capability health ledger', () => {
  assert.match(workflow, /SELF_AUDIT_HEARTBEAT_NOT_PERSISTED/);
  assert.match(workflow, /SELF_AUDIT_REPORT_NOT_PERSISTED/);
  assert.match(workflow, /SELF_AUDIT_LEDGER_NOT_PERSISTED/);
  assert.match(workflow, /capability_ledger_count/);
  assert.match(workflow, /secret_values_exposed:false/);
});

test('self-audit uses existing exact-SHA parallel proof, never puts or deletes production secrets', () => {
  assert.ok(workflow.includes('PROOF_KEY_B64: ${{ secrets.MEL_BACKUP_ENCRYPTION_KEY_B64 }}'));
  assert.ok(workflow.includes('SELF_AUDIT_PARALLEL_PROOF_SOURCE_INVALID'));
  assert.ok(workflow.includes('x-mel-parallel-proof: ${TOKEN}'));
  assert.ok(workflow.includes('MEL_PARALLEL_PROOF_V1:'));
  assert.ok(workflow.includes('meliturgos-parallel-proof-salt-v1'));
  assert.ok(downstream.includes('MEL_PARALLEL_PROOF_V1:'));
  assert.ok(deploy.includes('MEL_PARALLEL_PROOF_TOKEN:'));
  assert.ok(!workflow.includes('npx wrangler secret '));
  assert.ok(!workflow.includes('MEL_LAUNCH_BOOTSTRAP_TOKEN --env='));
  assert.ok(!workflow.includes('CLOUDFLARE_API_TOKEN:'));
  assert.ok(workflow.includes("|| 'mel-self-audit-production-proof' }}"));
  assert.ok(!workflow.includes('group: mel-launch-bootstrap-token'));
});

test('release smoke capability and parallel proof remain constrained to safe exact-SHA routes', () => {
  assert.ok(security.includes('PARALLEL_PROOF_ALLOWLIST'));
  assert.ok(security.includes("'/api/gen2/capabilities/execute'"));
  assert.ok(security.includes("'/api/gen2/code/self-check'"));
  assert.ok(security.includes('parallelAuthorized'));
  assert.ok(workflow.includes('"level":"HEARTBEAT"'));
});

test('parallel proof heredoc is closed at Bash root after YAML indentation stripping', () => {
  const block=workflow.slice(workflow.indexOf('      - name: Prove exact-SHA persistent self-audit heartbeat'),workflow.indexOf('      - name: Upload sanitized self-audit proof'));
  const openings=(block.match(/<<'NODE'/g)||[]).length;
  const terminators=(block.match(/^ {10}NODE$/gm)||[]).length;
  assert.equal(openings,terminators,'every heredoc terminator must align to Bash column 0');
  assert.ok(openings>=2);
});

test('PR proof queues are isolated by PR number without changing production serialization', () => {
  const max2 = fs.readFileSync('.github/workflows/max2-cutover-readonly-evidence.yml','utf8');
  for (const [source, prPrefix, productionGroup] of [
    [workflow, 'mel-self-audit-contract', 'mel-self-audit-production-proof'],
    [max2, 'max2-cutover-contract', 'max2-cutover-readonly-evidence'],
  ]) {
    const expected = "  group: ${{ github.event_name == 'pull_request' && format('" + prPrefix + "-{0}', github.event.pull_request.number) || '" + productionGroup + "' }}";
    const concurrency = source.split('\nconcurrency:\n')[1].split('\njobs:\n')[0];
    assert.ok(concurrency.split('\n').includes(expected), prPrefix + ' must not share the production queue');
    assert.match(concurrency, /^  cancel-in-progress: false$/m);
    assert.equal((concurrency.match(/^  group:/gm) || []).length, 1);
  }
  assert.match(workflow, /production-proof:\n    if: \(github\.event_name == 'workflow_run' && github\.event\.workflow_run\.conclusion == 'success'\) \|\| github\.event_name == 'workflow_dispatch'/);
  assert.equal((max2.match(/github\.actor == github\.repository_owner && github\.triggering_actor == github\.repository_owner/g) || []).length, 2);
});
