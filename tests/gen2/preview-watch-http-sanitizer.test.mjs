import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { sanitizedPreviewWatchFailure } from '../../scripts/sanitize-preview-watch-http.mjs';

test('GEN2-42 preview reports 503 and safe provider codes only', () => {
  const result = sanitizedPreviewWatchFailure({
    code: 'ECOSYSTEM_WATCH_TEMPORARILY_UNAVAILABLE',
    detail: 'secret-token-123456789 private prompt text',
  }, '503');
  assert.deepEqual(result, {
    ok: false,
    code: 'GEN2_42_PREVIEW_WATCH_HTTP_FAILED',
    http_status: 503,
    provider_code: 'ECOSYSTEM_WATCH_TEMPORARILY_UNAVAILABLE',
  });
  assert.doesNotMatch(JSON.stringify(result), /secret-token|private prompt/);
});
test('unsanitized exception messages cannot leak into preview proof logs', () => {
  const response = sanitizedPreviewWatchFailure({
    error: { code: 'Bearer secret-token-123456789' },
    stack: 'internal worker stack private prompt',
  }, 503);
  assert.equal(response.provider_code, 'UNCLASSIFIED');
  assert.doesNotMatch(JSON.stringify(response), /secret-token|prompt|stack/);
  assert.equal(sanitizedPreviewWatchFailure(null, 'bogus').http_status, 0);
});
test('failed GEN2-42 watch never counts as proof and does not retry forced POST blindly', () => {
  const workflow = readFileSync('.github/workflows/deploy-candidate-preview.yml', 'utf8');
  const start = workflow.indexOf('- name: Run isolated GEN2-42 sourced watch proof');
  const end = workflow.indexOf('\n      - name:', start + 10);
  const step = workflow.slice(start, end < 0 ? undefined : end);
  assert.match(step, /WATCH_HTTP_CODE="\$\(curl/);
  assert.match(step, /--write-out '%\{http_code\}'/);
  assert.match(step, /node scripts\/sanitize-preview-watch-http\.mjs capability-watch-run\.json/);
  assert.match(step, /if \[ "\$\{WATCH_HTTP_CODE\}" != "200" \]; then[\s\S]*?exit 1/);
  assert.doesNotMatch(step, /--retry(?:\s|$)|--retry-all-errors/);
  assert.doesNotMatch(step, /cat capability-watch-run\.json/);
});


test('Preview capture starts only after successful canonical deployment or explicit canonical manual dispatch',()=>{
 const w=readFileSync('.github/workflows/capture-candidate-preview.yml','utf8');
 assert.doesNotMatch(w,/^  push:/m);
 assert.match(w,/workflow_run:\n    workflows: \[deploy-candidate-preview\]\n    types: \[completed\]/);
 for(const guard of ["github.event.workflow_run.conclusion == 'success'","github.event.workflow_run.head_branch == 'candidate/mel-clean-autonomy'","github.event.workflow_run.head_repository.full_name == github.repository","github.event.workflow_run.repository.full_name == github.repository","github.event.workflow_run.path == '.github/workflows/deploy-candidate-preview.yml'","github.ref == 'refs/heads/candidate/mel-clean-autonomy'"])assert.ok(w.includes(guard),guard);
 assert.ok(w.includes('ref: ${{ env.CAPTURE_SHA }}'));
 assert.ok(w.includes('name: mel-preview-themes-${{ env.CAPTURE_SHA }}'));
 assert.ok(w.indexOf('Verify canonical candidate is still current')<w.indexOf('Derive isolated preview credential'));
 assert.ok(w.indexOf('Verify live isolated Preview matches exact capture SHA')<w.indexOf('Verify deployed browser login surface'));
 assert.ok(w.indexOf('Reverify live Preview SHA before publishing screenshots')<w.indexOf('Upload all preview theme screenshots'));
 assert.equal((w.match(/p\.deployed_sha!==process\.env\.CAPTURE_SHA/g)||[]).length,2);
 assert.equal((w.match(/EXACT_DEPLOYMENT_EXPECTATION/g)||[]).length,2);
 assert.match(w,/persist-credentials: false/);
});
