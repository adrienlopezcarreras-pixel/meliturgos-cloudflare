import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('MAX3 exact pinned local MiMo uses the bounded answer mode, without weakening result admission', async () => {
  const source = await readFile(new URL('../../assets/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  const served = await readFile(new URL('../../dist/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  assert.equal(served, source);
  const scope = /if \(\$strictLocal -and \$pinnedDigest -and \$pinnedModel -ceq 'mimo-v2\.6:9b-q4_K_M' -and\s+\$null -ne \$payload\.PSObject\.Properties\['max3_job_id'\] -and\s+-not \[string\]::IsNullOrWhiteSpace\(\[string\]\$payload\.max3_job_id\)\) \{\s+\$body\.think = \$false\s+\}/;
  const match = source.match(scope);
  assert.ok(match, 'thinking mode must be constrained to the pinned MAX3 local code task');
  assert.equal((source.match(/\$body\.think = \$false/g) || []).length, 1);
  const body = source.indexOf('$body = @{\n        model=[string]$state.model');
  const serialize = source.indexOf('$body=$body | ConvertTo-Json', body);
  assert.ok(body >= 0 && body < match.index && match.index < serialize);
  const response = source.slice(serialize);
  assert.match(response, /SOVEREIGNTY_AI_PINNED_RESULT_INCOMPLETE/);
  assert.match(response, /\$response\.done_reason -cne "stop"/);
  assert.match(response, /SOVEREIGNTY_AI_PINNED_MODEL_MISMATCH/);
  assert.match(response, /SOVEREIGNTY_AI_LOCAL_EMPTY_RESPONSE/);
});
