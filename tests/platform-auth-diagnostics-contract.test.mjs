import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const workflow = readFileSync(new URL('../.github/workflows/activate-platform-capabilities.yml',import.meta.url),'utf8');

test('pull request runs diagnostics contract without production mutation', () => {
  assert.match(workflow,/auth-diagnostics-contract:\n\s+if: github\.event_name == 'pull_request'/);
  assert.match(workflow,/node --test tests\/platform-auth-diagnostics-contract\.test\.mjs/);
  assert.match(workflow,/activate-and-prove:\n\s+if: github\.event_name != 'pull_request'/);
  assert.match(workflow,/platform-auth-contract-\{0\}/);
  assert.match(workflow,/\|\| 'mel-launch-bootstrap-token'/);
});

test('production proof uses immutable per-deployment authorization and verifies exact SHA', () => {
  assert.match(workflow,/PROOF_KEY_B64: \$\{\{ secrets\.MEL_BACKUP_ENCRYPTION_KEY_B64 \}\}/);
  assert.match(workflow,/meliturgos-parallel-proof-salt-v1/);
  assert.match(workflow,/MEL_PARALLEL_PROOF_V1:/);
  assert.match(workflow,/x-mel-parallel-proof: \$\{TOKEN\}/);
  assert.match(workflow,/api\/internal\/release-launch-bootstrap/);
  assert.match(workflow,/RELEASE_IDENTITY_VERIFIED/);
  assert.match(workflow,/PLATFORM_EXACT_SHA_IDENTITY_MISMATCH/);
  assert.ok(workflow.indexOf('PLATFORM_EXACT_SHA_IDENTITY_MISMATCH') < workflow.indexOf('capability cloudflare.workers.read'));
  assert.doesNotMatch(workflow,/wrangler secret (?:put|delete) MEL_LAUNCH_BOOTSTRAP_TOKEN/);
  assert.doesNotMatch(workflow,/x-mel-launch-bootstrap: \$\{TOKEN\}/);
});

test('401 refusal remains sanitized and fails closed without propagation retry', () => {
  assert.match(workflow,/REDACTED_AUTH_ERROR/);
  assert.match(workflow,/Parallel proof authorization rejected; refusing further retries/);
  assert.doesNotMatch(workflow,/cat\s+"?\$\{out\}"?/);
  assert.doesNotMatch(workflow,/openssl rand -hex 32/);
});

test('post-release capability checks read existing bindings and never rotate Worker secrets', () => {
  assert.match(workflow,/Verify existing runtime bindings without mutating production/);
  assert.match(workflow,/wrangler secret list --name meliturgos --format json/);
  assert.match(workflow,/PLATFORM_RUNTIME_BINDINGS_MISSING/);
  assert.match(workflow,/GITHUB_RUNTIME_CREDENTIAL=/);
  assert.match(workflow,/proof_mutated_production_secrets:false/);
  assert.doesNotMatch(workflow,/wrangler\\s+secret\\s+(?:put|delete)/);
  assert.doesNotMatch(workflow,/MEL_GITHUB_TOKEN: \\$\\{\\{ secrets/);
  assert.ok(workflow.indexOf('PLATFORM_RUNTIME_BINDINGS_MISSING') < workflow.indexOf('PLATFORM_EXACT_SHA_IDENTITY_MISMATCH'));
});

test('GitHub Actions relay dispatch allows enough time for the separate relay worker to drain its durable queue', () => {
  assert.match(workflow, /GITHUB_RELAY_JOB_ID/);
  assert.match(workflow, /for ATTEMPT in \$\(seq 1 180\); do/);
  assert.match(workflow, /RELAY_STATUS.*DISPATCHED/);
  assert.match(workflow, /test "\$\{RELAY_DONE\}" = "1"/);
});

test('Cloudflare read proofs share one relay dispatch and require both real results', () => {
  const block = workflow.slice(workflow.indexOf('          # Queue both independent read-only proofs'), workflow.indexOf('          # cloudflare.deployments.create is intentionally'));
  assert.ok(block.length > 0);
  const wake = block.indexOf('cloudflare-api-relay.yml/dispatches');
  assert.equal(block.split('cloudflare-api-relay.yml/dispatches').length - 1, 1);
  assert.ok(block.indexOf("capability cloudflare.workers.read '{") < wake);
  assert.ok(block.indexOf("capability cloudflare.deployments.read '{") < wake);
  assert.ok(block.indexOf('CF_DEPLOYMENTS_RELAY_JOB_ID=') < wake);
  assert.ok(block.indexOf('CF_WORKERS_RELAY_JOB_ID=') < wake);
  assert.ok(block.includes('CF_RELAY_DEADLINE=$((SECONDS + 360))'));
  assert.ok(block.includes('test "$'+'{CF_WORKERS_DONE}" = "1"'));
  assert.ok(block.includes('test "$'+'{CF_DEPLOYMENTS_DONE}" = "1"'));
  assert.ok(block.includes('Array.isArray(d?.result?.scripts)'));
  assert.ok(block.includes('Array.isArray(d?.result?.deployments)'));
  assert.ok(!block.includes('capability cloudflare.deployments.create'));
});


test('production platform proof runs the owner access audit without provider network probes', () => {
  assert.match(workflow,/capability access\\.audit '\\{\\"probe_pipedream\\":false,\\"probe_platform_access\\":false\\}' access-audit\\.json/);
  assert.match(workflow,/access_audit:/);
  assert.match(workflow,/secret_values_exposed:false/);
});
