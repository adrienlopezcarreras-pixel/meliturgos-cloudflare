import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { families } from '../scripts/ci/linux-contracts-plan.mjs';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const workflow = read('.github/workflows/gen2-17-multi-cycle-ci.yml');
const linux = read('.github/workflows/linux-contracts-ci.yml');

test('MAX PR validation cancels obsolete runs only for the same PR; other events are isolated', () => {
  assert.doesNotMatch(workflow, /^  pull_request:/m);
  assert.match(linux, /^  pull_request:/m);
  assert.match(linux, /^concurrency:\s*$/m);
  assert.ok(linux.includes("group: linux-contracts-${{ github.event_name == 'pull_request' && github.event.pull_request.number || github.run_id }}"));
  assert.ok(linux.includes("cancel-in-progress: ${{ github.event_name == 'pull_request' }}"));
  assert.ok(workflow.includes("cancel-in-progress: ${{ github.event_name == 'pull_request' }}"));
});

test('MAX targeted and complete suites are retained; dispatch and push proof are not cancelled', () => {
  assert.match(workflow, /^  workflow_dispatch:/m);
  assert.match(workflow, /^  push:/m);
  assert.ok(workflow.includes("work/gen2-17-multi-cycle-proof"));
  assert.match(workflow, /gen2-17-targeted:/);
  assert.match(workflow, /gen2-17-full-suite:/);
  assert.match(workflow, /needs: gen2-17-targeted/);
  assert.match(workflow, /run: npm test/);
  const family = families.find(f => f.name === 'gen2-17-multi-cycle-ci');
  assert.ok(family?.full && family?.security && family?.check && family?.install);
  for (const path of family.paths) assert.ok(linux.includes("      - '" + path + "'"), path);
  for (const path of [...family.tests, ...family.zeroCostTests, ...family.syntax]) assert.ok(workflow.includes(path), path);
  assert.ok(linux.includes("if(plan.full)"));
  assert.ok(linux.includes("run('npm',['test'])"));
  assert.ok(linux.includes("MEL_TEST_VERIFIED_ZERO_COST_PROVIDERS:'1'"));
});
