import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { spawnSync } from 'node:child_process';
import { assessMelCorePreview } from '../scripts/check-mel-core-isolation.mjs';

test('current preview is rejected for the known activation, inference and production-contact risks', async () => {
  const config = JSON.parse(await readFile(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  const result = assessMelCorePreview(config);
  assert.equal(result.status, 'NO_GO');
  for (const finding of [
    'AUTONOMY_ENGINE_NOT_EXPLICITLY_DISABLED',
    'MEL_MAX2_RUNTIME_ENABLED_NOT_EXPLICITLY_DISABLED',
    'MEL_MAX2_LOCAL_RUNTIME_ENABLED_NOT_EXPLICITLY_DISABLED',
    'MAX3_ORCHESTRATOR_ENABLED_NOT_EXPLICITLY_DISABLED',
    'MEL_LORA_CONTINUOUS_TRAINING_NOT_EXPLICITLY_DISABLED',
    'WORKERS_AI_BINDING_PRESENT',
    'SERVICE_BINDINGS_PRESENT',
    'EXTERNAL_URL_VAR:MEL_PREVIEW_AUTH_VERIFY_URL',
  ]) assert.ok(result.static_findings.includes(finding), finding);
});

test('static configuration alone never grants permission to start or proves isolation', () => {
  const vars = {
    MEL_AUTONOMY_ENGINE: 'DISABLED',
    MEL_MAX2_RUNTIME_ENABLED: 'false',
    MEL_MAX2_LOCAL_RUNTIME_ENABLED: 'false',
    MEL_MAX2_LOCAL_TEACHER_ENABLED: 'false',
    MAX3_ORCHESTRATOR_ENABLED: 'false',
    MEL_LORA_CONTINUOUS_TRAINING: 'false',
    MEL_SHARDVAULT_AUTONOMOUS: 'false',
    TEST_SERVER: 'http://127.0.0.1:17693',
  };
  const result = assessMelCorePreview({ env: { preview: { vars } } });
  assert.equal(result.status, 'NO_GO');
  assert.deepEqual(result.static_findings, []);
  assert.ok(result.missing_proofs.includes('RUNTIME_EGRESS_AND_COST_ISOLATION'));
  assert.ok(result.missing_proofs.includes('COMPANION_PHYSICAL_ISOLATION'));
  assert.throws(() => assessMelCorePreview({}), { message: 'PREVIEW_CONFIG_REQUIRED' });
});

test('preflight command stays read-only and exits nonzero for the repository preview', () => {
  const result = spawnSync(process.execPath, ['scripts/check-mel-core-isolation.mjs'], {
    cwd: new URL('..', import.meta.url), encoding: 'utf8',
  });
  assert.equal(result.status, 1, result.stderr);
  assert.equal(JSON.parse(result.stdout).status, 'NO_GO');
});
