import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const workflow = readFileSync(new URL('../.github/workflows/deploy-cloudflare-release.yml', import.meta.url), 'utf8');
const step = workflow.slice(workflow.indexOf('      - name: Verify persistent bindings and stage missing heartbeat and MAX2 settings'));
const script = step.match(/node - <<'NODE'\n([\s\S]*?)\n\s+NODE/)[1];
const audience = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const record = JSON.stringify({ enabled: true, revoked: false, audience, scope: 'companion:status', expires_at: 1, sha256: 'a'.repeat(64) });
function stage(overrides = {}) {
  let written;
  const files = {
    'production-secret-names.json': '[]',
    'media-vault-release-secrets.json': '{}',
    'wrangler.jsonc': '{"secrets":{"required":["existing"]}}'
  };
  files['production-secret-names.json'] = '[{"name":"existing"}]';
  const fs = {
    readFileSync: path => files[path],
    writeFileSync: (path, data) => { assert.equal(path, 'media-vault-release-secrets.json'); written = JSON.parse(data); }
  };
  runInNewContext(script, {
    require: name => { assert.equal(name, 'fs'); return fs; },
    process: { env: {
      COPILOT_MCP_CREDENTIAL: record, GITHUB_EVENT_NAME: 'workflow_dispatch', APPROVAL: 'DEPLOY_APPROVED',
      AUTONOMOUS_DISPATCH: 'false', GITHUB_ACTOR: 'owner', GITHUB_REPOSITORY_OWNER: 'owner', ...overrides
    } },
    console: { log() {}, warn() {} }
  });
  return written;
}

test('only an explicitly approved owner release stages the service credential', () => {
  assert.equal(stage().COPILOT_MCP_CREDENTIAL, record);
  for (const override of [
    { GITHUB_EVENT_NAME: 'push' }, { APPROVAL: 'AUTONOMOUS_POLICY' },
    { AUTONOMOUS_DISPATCH: 'true' }, { GITHUB_ACTOR: 'other' },
    { COPILOT_MCP_CREDENTIAL: '' }
  ]) assert.equal(stage(override), undefined);
  assert.throws(() => stage({ COPILOT_MCP_CREDENTIAL: '{}' }), /COPILOT_MCP_CREDENTIAL_INVALID/);
});
