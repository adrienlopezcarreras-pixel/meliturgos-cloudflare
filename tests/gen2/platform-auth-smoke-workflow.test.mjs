import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';

const workflow = fs.readFileSync('.github/workflows/gen2-36-authenticated-provider-smokes.yml', 'utf8');

test('GEN2-36 authenticated provider smoke is main-only and uses explicit GitHub Actions write permission', () => {
  const caller=fs.readFileSync('.github/workflows/main-authenticated-proofs.yml','utf8');
  const parent=fs.readFileSync('.github/workflows/linux-main-specialized-ci.yml','utf8');
  const master=fs.readFileSync('.github/workflows/candidate-fast-forward.yml','utf8');
  assert.match(master,/^  push:\n    branches: \[main\]/m);
  assert.doesNotMatch(parent,/^  push:/m);
  assert.match(parent,/^  workflow_call:/m);
  assert.doesNotMatch(caller,/^  push:/m);
  assert.match(caller,/^  workflow_call:/m);
  assert.doesNotMatch(workflow,/^  push:/m);
  assert.match(workflow,/^  workflow_call:/m);
  assert.match(caller,/uses: \.\/\.github\/workflows\/gen2-36-authenticated-provider-smokes\.yml/);
  assert.match(workflow, /workflow_dispatch:/);
  assert.match(workflow, /actions: write/);
  assert.match(workflow, /gen2-36-provider-write-smoke\.yml\/dispatches/);
});

test('GEN2-36 external provider smoke stays non-destructive outside the harmless GitHub dispatch', () => {
  assert.match(workflow, /api\.cloudflare\.com\/client\/v4\/accounts\/\$\{CLOUDFLARE_ACCOUNT_ID\}/);
  assert.doesNotMatch(workflow, /api\.cloudflare\.com[^\n]*(?:--request|-X)\s+(?:POST|PUT|PATCH|DELETE)/i);
  assert.doesNotMatch(workflow, /api\.vercel\.com[^\n]*(?:--request|-X)\s+(?:POST|PUT|PATCH|DELETE)/i);
  assert.doesNotMatch(workflow, /wrangler\s+deploy|vercel\s+deploy/i);
});

test('GEN2-36 free-first smoke excludes paid Vercel and fails closed for remaining provider credentials or target mismatch', () => {
  assert.doesNotMatch(workflow, /vercel-auth-smoke|VERCEL_TOKEN|api\.vercel\.com/i);
  assert.match(workflow, /test -n "\$CLOUDFLARE_API_TOKEN"/);
  assert.match(workflow, /test -n "\$CLOUDFLARE_ACCOUNT_ID"/);
  assert.match(workflow, /CLOUDFLARE_ACCOUNT_TARGET_MISMATCH/);
  assert.doesNotMatch(workflow, /MEL_CLOUDFLARE_SCRIPT="\\\$MEL_CLOUDFLARE_SCRIPT"/);
});
