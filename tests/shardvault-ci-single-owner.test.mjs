import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {families} from '../scripts/ci/linux-contracts-plan.mjs';
const read = name => readFileSync(new URL('../.github/workflows/' + name, import.meta.url), 'utf8');

test('ShardVault PR validation has a single owner and retains the former mirror trigger paths', () => {
  const ci = read('shardvault-ci.yml');
  const mirror = read('shardvault-github-code-mirror.yml');
  const family=families.find(f=>f.name==='shardvault-ci');
  assert.ok(family);
  const pr = read('linux-contracts-ci.yml').split('  workflow_dispatch:')[0];
  assert.doesNotMatch(ci, /^  pull_request:/m);
  for (const p of [".github/workflows/shardvault-github-code-mirror.yml","src/platform/github-action-relay.js","wrangler.jsonc","src/continuity/shardvault-code-target-policy.js","src/evolution/launch-readiness.js","scripts/fulfill-preview-code-mirror.mjs","scripts/release-autonomy-deep-proof.sh",".github/workflows/deploy-candidate-preview.yml","tests/release-shardvault-prep.test.mjs","package.json","package-lock.json","src/continuity/shardvault-runtime.js","tests/shardvault-*.test.mjs",".github/workflows/deploy-cloudflare-release.yml"]) {
    assert.ok(pr.includes("'" + p + "'"), 'missing PR coverage: ' + p);
    assert.ok(family.paths.includes(p), 'missing ShardVault route: ' + p);
  }
  assert.match(ci, /node --test tests\/shardvault-\*\.test\.mjs/);
  assert.doesNotMatch(mirror, /^  pull_request:/m);
  assert.doesNotMatch(mirror, /^  contract:/m);
  assert.match(mirror, /^  workflow_dispatch:/m);
  assert.match(mirror, /SHARDVAULT_GITHUB_CODE_MIRROR_ROUNDTRIP_VERIFIED/);
  assert.match(ci, /cancel-in-progress: \$\{\{ github.event_name == 'pull_request' \}\}/);
  assert.match(ci, /npm run check/);
  assert.match(ci, /run: npm test/);
});


test('release-only changes keep ShardVault PR checks without redundant post-merge runs', () => {
  const ci = read('shardvault-ci.yml');
  const pr = read('linux-contracts-ci.yml').split('  workflow_dispatch:')[0];
  assert.doesNotMatch(ci, /^  pull_request:/m);
  const push = ci.slice(ci.indexOf('  push:'), ci.indexOf('concurrency:'));
  assert.doesNotMatch(push,/branches:\n      - main\n/);
  for (const p of ['.github/workflows/deploy-cloudflare-release.yml', 'scripts/release-autonomy-deep-proof.sh']) {
    assert.ok(pr.includes("'" + p + "'"), p);
    assert.ok(!push.includes("'" + p + "'"), p);
  }
  for (const p of ['src/continuity/shardvault-runtime.js', 'tests/shardvault-*.test.mjs', 'tests/release-shardvault-prep.test.mjs', 'package-lock.json']) assert.ok(push.includes("'" + p + "'"), p);
  assert.match(read('full-candidate-ci.yml'), /npm test/);
});
