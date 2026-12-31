import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { max2LegacyExecutionRetired } from '../src/evolution/max2-retirement.js';

test('MAX3 is selected without granting a mission or reactivating MAX2', () => {
  const { vars } = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  assert.equal(vars.MEL_AUTONOMY_ENGINE, 'MAX3_ONLY');
  assert.equal(max2LegacyExecutionRetired(vars), true);
  assert.equal(vars.MEL_MAX2_RETIRED, 'true');
  for (const key of ['MAX3_ASSIGNMENT_ENABLED', 'MAX3_CODER_ENABLED', 'MAX3_ORCHESTRATOR_ENABLED'])
    assert.equal(vars[key], 'false', key);
});
