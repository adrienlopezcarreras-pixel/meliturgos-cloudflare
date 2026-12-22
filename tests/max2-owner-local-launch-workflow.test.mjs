import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('MAX2 owner mandate selects the verified release without manual identifiers', async () => {
  const workflow = await readFile(new URL('../.github/workflows/max2-owner-local-launch.yml', import.meta.url), 'utf8');
  const inputs = workflow.slice(workflow.indexOf('    inputs:'), workflow.indexOf('permissions:'));
  assert.match(inputs, /confirm:\s+[\s\S]*?type: choice[\s\S]*?DELIVER_LOCAL_MAX2/);
  assert.doesNotMatch(inputs, /^\s{6}(?:sha|revision|owner_version|release_run):/m);
  assert.match(workflow, /TARGET_SHA="\$GITHUB_SHA"/);
  assert.match(workflow, /gh run list --repo "\$GITHUB_REPOSITORY" --workflow deploy-cloudflare-release\.yml --commit "\$TARGET_SHA" --status success/);
  assert.match(workflow, /owner_control_version/);
  assert.match(workflow, /DELIVER_LOCAL_MAX2/);
  assert.match(workflow, /delivery_until_stop==true/);
});
