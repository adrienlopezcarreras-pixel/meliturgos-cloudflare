import test from 'node:test';
import { readEffectiveReleaseWorkflowSync } from './helpers/effective-release-workflow.mjs';
import assert from 'node:assert/strict';
import { readFileSync, mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const workflow = readEffectiveReleaseWorkflowSync();

test('production GEN2-38 model plan proof uses one bounded request and surfaces transport failures', () => {
  const start = workflow.indexOf('GEN_PLAN_CODE="$(curl');
  const end = workflow.indexOf('if [ "$GEN_PLAN_CODE" != "200" ]; then', start);
  assert.ok(start >= 0 && end > start, 'production plan generation gate exists');
  const proof = workflow.slice(start, end);
  assert.match(proof, /--max-time 120/);
  assert.doesNotMatch(proof, /--retry 1 --retry-all-errors/,
    'the fan-out already has bounded provider retries; do not add a second 120s curl retry');
  assert.match(proof, /"id":"work\.plan\.generate"/);
  assert.match(proof, /"maxCandidates":2/);
  assert.match(proof, /--output production-gen2-38-generated\.json/);
  assert.match(proof, /\|\| true\)"/,
    'curl transport failure must reach the explicit sanitized non-200 release gate');
  const failureGateEnd = workflow.indexOf('SAVE_BODY=', end);
  const failureGate = workflow.slice(end, failureGateEnd > end ? failureGateEnd : end + 4000);
  assert.match(failureGate, /GEN2-38 sanitized diagnostic code:/,
    'provider failures must emit only sanitized diagnostic evidence');
  assert.match(failureGate, /Production autonomy proof response withheld from CI logs/,
    'raw provider responses must remain withheld from CI logs');
  assert.match(failureGate, /exit 55/,
    'provider or transport failure must still fail release verification and trigger rollback');
});

test('production release does not repeat mutating Work plan endpoints as transport retries', () => {
  const start = workflow.indexOf('PLAN_CODE="$(curl');
  const end = workflow.indexOf('if [ "$PLAN_CODE" != "200" ]; then', start);
  assert.ok(start >= 0 && end > start);
  assert.doesNotMatch(workflow.slice(start, end), /--retry-all-errors/,
    'only the non-persistent AI planning proof is eligible for transport retries');
});

test('production Council proof uses a bounded per-model deadline and one transient transport retry', () => {
  const start = workflow.indexOf('COUNCIL_CODE="$(curl');
  const end = workflow.indexOf('if [ "${COUNCIL_CODE}" != "200" ]; then', start);
  assert.ok(start >= 0 && end > start, 'production Council request is present');
  const proof = workflow.slice(start, end);
  assert.match(proof, /--max-time 115 --retry 1 --retry-all-errors --retry-delay 2/);
  assert.match(proof, /"id":"model\.council"/);
  assert.match(proof, /"maxCandidates":4,"timeoutMs":15000/);
  assert.match(proof, /--output production-mel-council-02\.json/);
  assert.match(proof, /\|\| COUNCIL_CODE=000/, 'any nonzero curl status must force a non-200 fail-closed gate');
  const gateEnd = workflow.indexOf('# GEN2-38: prove pure planning', end);
  assert.ok(gateEnd > end);
  const checks = workflow.slice(end, gateEnd);
  assert.match(checks, /node scripts\/check-release-council-proof\.mjs production-mel-council-02\.json --http-failure \|\| true[\s\S]*?exit 52/,
    'HTTP failure must emit only sanitized diagnostics and still stop the deployment');
  assert.match(checks, /exit 52\s+fi\s+node scripts\/check-release-council-proof\.mjs production-mel-council-02\.json\s+fi/,
    'success must still pass the strict independent-model and synthesis verifier');
});

test('production Council timeout leaves other write-capable proof calls without retries', () => {
  for (const identifier of ['SAVE_CODE="$(curl', 'GET_CODE="$(curl']) {
    const start = workflow.indexOf(identifier);
    assert.ok(start >= 0, `expected proof call ${identifier}`);
    const curlEnd = workflow.indexOf('--write-out', start);
    assert.ok(curlEnd > start);
    assert.doesNotMatch(workflow.slice(start, curlEnd), /--retry-all-errors/,
      'Council-only timeout hardening must not retry D1 mutation or subsequent proof calls');
  }
});

test('Council shell gate never classifies stale or partial bodies after transport failure', () => {
  const script = readFileSync(new URL('../scripts/release-autonomy-deep-proof.sh', import.meta.url), 'utf8');
  const start = script.indexOf('  rm -f -- production-mel-council-02.json');
  const end = script.indexOf('\nfi\n\n# GEN2-38: prove pure planning', start);
  assert.ok(start >= 0 && end > start);
  const gate = script.slice(start, end);
  for (const [mode, expectedStatus, marker] of [
    ['partial', 52, null], ['http503', 52, 'MOCK_NODE_HTTP_FAILURE'], ['http200', 0, 'MOCK_NODE_STRICT'],
  ]) {
    const dir = mkdtempSync(join(tmpdir(), 'council-gate-'));
    try {
      writeFileSync(join(dir, 'production-mel-council-02.json'), '{"code":"STALE"}');
      const harness = [
        'set -eu',
        'BASE_URL=https://example.invalid; BOOTSTRAP_TOKEN=mock',
        'curl() {',
        '  test ! -e production-mel-council-02.json || return 99',
        '  printf \'{"code":"COUNCIL_SYNTHESIS_FAILED"}\' > production-mel-council-02.json',
        '  case "$MOCK_MODE" in partial) printf 200; return 18;; http503) printf 503;; http200) printf 200;; esac',
        '}',
        'node() { if [ "$#" = 3 ] && [ "$3" = --http-failure ]; then echo MOCK_NODE_HTTP_FAILURE; return 1; else echo MOCK_NODE_STRICT; fi; }',
        gate,
      ].join('\n');
      const result = spawnSync('bash', ['-c', harness], {
        cwd: dir, env: { ...process.env, MOCK_MODE: mode }, encoding: 'utf8',
      });
      assert.equal(result.status, expectedStatus, result.stderr);
      if (marker) assert.match(result.stdout, new RegExp(marker));
      else {
        assert.match(result.stdout, /response body not classified/);
        assert.doesNotMatch(result.stdout, /MOCK_NODE/);
      }
    } finally { rmSync(dir, { recursive: true, force: true }); }
  }
});
