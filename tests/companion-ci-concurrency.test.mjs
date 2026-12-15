import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {families,mainSpecializedPaths} from '../scripts/ci/linux-contracts-plan.mjs';

const workflows = [
  '.github/workflows/companion-auth-bootstrap-ci.yml',
  '.github/workflows/companion-mcp-readonly.yml',
  '.github/workflows/companion-proposal-contract.yml'
];

test('Companion validation workflows coalesce pending runs per PR without cancelling active jobs', () => {
  for (const relative of workflows) {
    const text = readFileSync(new URL('../' + relative, import.meta.url), 'utf8');
    assert.match(text, /concurrency:\s*\n\s+group:\s*\$\{\{\s*github\.workflow\s*\}\}-\$\{\{\s*github\.event\.pull_request\.number\s*\|\|\s*github\.ref\s*\}\}/, relative);
    assert.match(text, /cancel-in-progress:\s*false/, relative);
  }
});

test('OAuth bootstrap runs on pull requests that change dependency or deploy preflight inputs', () => {
  const text = readFileSync(new URL('../.github/workflows/companion-auth-bootstrap-ci.yml', import.meta.url), 'utf8');
  const push = mainSpecializedPaths['companion-auth-bootstrap-ci'].map(p=>"      - '"+p+"'").join('\n');
  const entry = readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml', import.meta.url), 'utf8');
  const family = families.find(f=>f.name==='companion-auth-bootstrap-ci');
  assert.ok(family);
  const pull = family.paths.map(p=>"      - '"+p+"'").join('\n');
  assert.doesNotMatch(text,/^  pull_request:/m);
  assert.match(text,/^  workflow_call:/m);
  for(const p of family.paths)assert.ok(entry.includes("      - '"+p+"'"),p);
  for (const path of ['scripts/check-companion-auth-deploy.mjs', 'scripts/check-companion-powershell-discovery.mjs', 'package.json', 'package-lock.json']) {
    assert.ok(push.includes("'" + path + "'"), 'push path missing: ' + path);
    assert.ok(pull.includes("'" + path + "'"), 'pull_request path missing: ' + path);
  }
});

test('OAuth automatic qualification runs once per feature PR and retains main pushes and manual recovery', () => {
  const text = readFileSync(new URL('../.github/workflows/companion-auth-bootstrap-ci.yml', import.meta.url), 'utf8');
  const push = mainSpecializedPaths['companion-auth-bootstrap-ci'].map(p=>"      - '"+p+"'").join('\n');
  const entry = readFileSync(new URL('../.github/workflows/linux-contracts-ci.yml', import.meta.url), 'utf8');
  const family = families.find(f=>f.name==='companion-auth-bootstrap-ci');
  assert.ok(family);
  const pull = family.paths.map(p=>"      - '"+p+"'").join('\n');
  assert.doesNotMatch(text,/^  pull_request:/m);
  assert.match(text,/^  workflow_call:/m);
  for(const p of family.paths)assert.ok(entry.includes("      - '"+p+"'"),p);
  const paths = s => [...s.matchAll(/^      - '([^']+)'$/gm)].map(m => m[1]).sort();
  assert.doesNotMatch(text,/^  push:/m);
  assert.doesNotMatch(pull, /branches(?:-ignore)?:/);
  // Release-only contracts are covered on the PR and by exact-SHA candidate CI.
  const releaseContract = 'tests/release-weekly-heavy-proofs.test.mjs';
  assert.ok(paths(pull).includes(releaseContract));
  assert.ok(!paths(push).includes(releaseContract));
  const policyContract = 'tests/companion-ci-concurrency.test.mjs';
  assert.ok(paths(pull).includes(policyContract));
  assert.ok(!paths(push).includes(policyContract));
  assert.deepEqual(paths(push), paths(pull).filter(p => ![releaseContract,policyContract].includes(p)));
  const candidate = readFileSync(new URL('../.github/workflows/full-candidate-ci.yml', import.meta.url), 'utf8');
  assert.match(candidate, /npm test/);
  assert.match(text, /^  workflow_dispatch:/m);
  assert.match(text, /node-version: '24'/);
  assert.match(text, /npx wrangler deploy --dry-run/);
  assert.match(text, /Run OAuth bootstrap and token boundary tests/);
});

test('live OAuth discovery uses the existing read-only job without claiming deployment readiness', () => {
  const text = readFileSync(new URL('../.github/workflows/companion-auth-bootstrap-ci.yml', import.meta.url), 'utf8');
  const start = text.indexOf('      - name: Observe live PowerShell OAuth discovery (read-only evidence)');
  const end = text.indexOf('      - name:', start + 1);
  assert.ok(start >= 0 && end > start);
  const step = text.slice(start, end);
  assert.match(step, /node scripts\/check-companion-powershell-discovery\.mjs --observe/);
  assert.doesNotMatch(step, /check-companion-powershell-discovery\.mjs (disabled|enabled|auth-only)/);
  assert.match(step, /Observed metadata mode: \$mode/);
  assert.match(step, /metadata_consistent!==true/);
  for (const indicator of ['activation_approved','consent_verified','execution_verified'])
    assert.ok(step.includes(indicator+'!==false'),indicator);
  assert.match(step, /Both endpoints advertise PowerShell; authorization and execution remain unverified/);
  assert.match(step, /GITHUB_STEP_SUMMARY/);
  assert.match(step, /deployment readiness remains unproven/);
  assert.doesNotMatch(step, /secrets\.|wrangler|curl|Authorization:/);
  assert.match(text, /permissions:\s*\n\s+contents: read/);
});

test('release-only PR uses short OAuth lane; auth inputs and uncertain changes retain full qualification', async () => {
  const { requiresFullOAuth } = await import('../scripts/ci/companion-oauth-scope.mjs');
  const wf = readFileSync(new URL('../.github/workflows/companion-auth-bootstrap-ci.yml', import.meta.url), 'utf8');
  const release = 'tests/release-weekly-heavy-proofs.test.mjs';
  assert.equal(requiresFullOAuth([release, '.github/workflows/deploy-cloudflare-release.yml'], wf), false);
  for (const p of ['src/companion-auth/index.js','src/devices/companion-mcp-oauth.js','wrangler.jsonc','package-lock.json','tests/companion-mcp-oauth.test.mjs','scripts/ci/companion-oauth-scope.mjs','.github/workflows/companion-auth-bootstrap-ci.yml']) {
    assert.equal(requiresFullOAuth([release,p],wf), true,p);
  }
  assert.equal(requiresFullOAuth([release,'tests/companion-ci-concurrency.test.mjs'],wf),true);
  assert.equal(requiresFullOAuth(['tests/companion-ci-concurrency.test.mjs'],wf),true);
  assert.equal(requiresFullOAuth([],wf),true);
  assert.equal(requiresFullOAuth(['other'],wf),true);
  assert.equal(requiresFullOAuth([release],''),true);
  assert.match(wf, /- name: Verify release Companion scope and rollback contracts\n        run: node --test tests\/release-weekly-heavy-proofs\.test\.mjs/);
});

test('native journal and codec changes do not request immediate MEL production release', () => {
  const release = readFileSync(new URL('../.github/workflows/mel-autonomous-production-release.yml', import.meta.url), 'utf8');
  const policy=JSON.parse(readFileSync(new URL('../scripts/ci/main-release-path-policy.json',import.meta.url),'utf8'));
  assert.doesNotMatch(release,/^  push:/m);
  assert.match(release,/^  workflow_call:/m);
  const nativePaths = ['windows-companion/ViaLocalActionJournal.cs','windows-companion/ViaLocalActionReceiptContract.cs','tests/windows/companion-local-action-journal-smoke.cs','tests/windows/companion-local-action-receipt-contract-smoke.cs'];
  const ignored = policy.ignore;
  for (const p of nativePaths) assert.ok(ignored.includes(p), p);
  assert.ok(!ignored.includes('windows-companion/**'));
  assert.match(release, /^  workflow_dispatch:/m);
  assert.match(release, /^  workflow_run:/m);
  assert.match(release, /^  schedule:\n    - cron: '7 \* \* \* \*'/m);
  const windows = readFileSync(new URL('../.github/workflows/windows-release-build.yml', import.meta.url), 'utf8');
  assert.match(windows, /'windows-companion\/\*\*'/);
  const journal = readFileSync(new URL('../.github/workflows/companion-local-action-journal.yml', import.meta.url), 'utf8');
  const runtime = readFileSync(new URL('../.github/workflows/companion-windows-runtime-ci.yml', import.meta.url), 'utf8');
  for (const p of nativePaths) assert.ok(runtime.includes("'" + p + "'"), p);
  assert.doesNotMatch(journal, /^  pull_request:/m);
});

test('native journal qualification cancels only superseded revisions of the same PR', () => {
  const journal = readFileSync(new URL('../.github/workflows/companion-local-action-journal.yml', import.meta.url), 'utf8');
  const runtime = readFileSync(new URL('../.github/workflows/companion-windows-runtime-ci.yml', import.meta.url), 'utf8');
  assert.ok(runtime.includes("group: companion-windows-runtime-${{ github.event_name == 'pull_request' && github.event.pull_request.number || github.run_id }}"));
  assert.ok(runtime.includes("cancel-in-progress: ${{ github.event_name == 'pull_request' }}"));
  assert.ok(journal.includes("group: companion-local-action-journal-${{ github.run_id }}"));
  assert.match(journal, /cancel-in-progress: false/);
  assert.match(journal, /^  workflow_dispatch:/m);
  assert.match(journal, /Compile strict native codec and qualify synthetic protocol cases/);
  assert.match(journal, /Compile isolated durable journal and qualify Windows fixtures/);
});


test('CapabilityBus resource proof runs in the separate read-only lane without expanding the OAuth bootstrap trigger',()=>{
  const workflow=readFileSync(new URL('../.github/workflows/companion-resource-stage-readonly.yml',import.meta.url),'utf8');
  const oauth=readFileSync(new URL('../.github/workflows/companion-auth-bootstrap-ci.yml',import.meta.url),'utf8');
  const start=workflow.indexOf('  capabilitybus-canonical-observation:');
  const end=workflow.indexOf('\n  preflight:',start);
  assert.ok(start>=0&&end>start);
  const lane=workflow.slice(start,end);
  for(const path of [
    'scripts/check-capability-resource-stage.mjs',
    'scripts/check-companion-capability-discovery.mjs',
    'tests/capability-resource-stage.test.mjs',
    'tests/companion-auth-capability-stage.test.mjs',
  ]){
    assert.ok(workflow.includes("'" + path + "'"),path);
  }
  assert.match(workflow,/^  pull_request:/m);
  assert.match(workflow,/node --test[\s\\\\]+tests\/capability-resource-stage\.test\.mjs/);
  assert.match(lane,/COMPANION_CLOUDFLARE_READONLY_TOKEN/);
  assert.doesNotMatch(lane,/secrets\.CLOUDFLARE_API_TOKEN|wrangler deploy|wrangler versions deploy/);
  assert.doesNotMatch(oauth,/check-capability-resource-stage\.mjs|capability-resource-stage\.test\.mjs/);
});
