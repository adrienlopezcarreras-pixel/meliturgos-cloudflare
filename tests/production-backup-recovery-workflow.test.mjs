import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

test('production backup recovery is owner-dispatched only and cannot deploy MEL or change MAX', async () => {
  const y=await readFile(new URL('../.github/workflows/mel-production-backup-recovery.yml',import.meta.url),'utf8');
  assert.match(y,/workflow_dispatch:/);
  assert.doesNotMatch(y,/^  (push|pull_request|schedule|workflow_run):/m);
  assert.match(y,/github.ref == 'refs\/heads\/main'/);
  assert.match(y,/github.actor == github.repository_owner/);
  assert.match(y,/github.triggering_actor == github.repository_owner/);
  assert.match(y,/group: mel-production-release-pipeline/);
  assert.match(y,/cancel-in-progress: false/);
  assert.match(y,/expected_production_sha:/);
  assert.match(y,/git merge-base --is-ancestor/);
  assert.match(y,/b\?\.source_sha!==process\.env\.CURRENT_PRODUCTION_SHA/);
  assert.match(y,/before.cloudflare_version_id!==after.cloudflare_version_id/);
  assert.match(y,/restore_candidate_verified!==true/);
  assert.match(y,/cleanup_refresher/);
  assert.doesNotMatch(y,/\/api\/gen2\/autonomy\/(max|resume|tick)|wrangler rollback|--name meliturgos/);
  assert.equal((y.match(/wrangler deploy/g)||[]).length,1);
  assert.match(y,/wrangler deploy --config "\$\{REFRESH_CONFIG\}"/);
});
