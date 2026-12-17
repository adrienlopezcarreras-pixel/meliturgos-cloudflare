import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

const workflow = readFileSync(new URL('../.github/workflows/activate-platform-capabilities.yml', import.meta.url), 'utf8');
const begin = workflow.indexOf('          # Capability health is diagnostic here');
const end = workflow.indexOf('          # Queue both independent read-only proofs', begin);
assert.ok(begin > 0 && end > begin);
const fragment = workflow.slice(begin, end).replace(/^ {10}/gm, '');
const good = '{"capabilities":[{"id":"cloudflare.workers.read","health":"HEALTHY","health_detail":"PRIVATE_DETAIL"}]}';

function run(first, next = first) {
  const cwd = mkdtempSync(join(tmpdir(), 'mel-preflight-'));
  try {
    const result = spawnSync('bash', ['-c', [
      'set -euo pipefail',
      'trap \'echo "gate=$PLATFORM_PROOF_STAGE"\' ERR',
      'attempts=0',
      'sleep() { :; }',
      'api_get() {',
      '  test "$1" = "/api/gen2/capabilities?refresh=1" || exit 89',
      '  attempts=$((attempts+1))',
      '  if [ "$attempts" = 1 ]; then printf %s "$FIRST" > "$2"; return "$RC1"; fi',
      '  printf %s "$NEXT" > "$2"; return "$RC2"',
      '}',
      fragment,
      'echo "attempts=$attempts"',
      'PLATFORM_PROOF_STAGE=required',
      'mandatory_proof() { return 17; }',
      'mandatory_proof',
      'echo INCORRECT_SUCCESS',
    ].join('\n')], {
      cwd, encoding: 'utf8', timeout: 10000,
      env: { PATH: process.env.PATH, FIRST: first[1], RC1: String(first[0]), NEXT: next[1], RC2: String(next[0]) },
    });
    assert.equal(result.status, 17, result.stderr);
    assert.match(result.stdout, /gate=required/);
    assert.doesNotMatch(result.stdout + result.stderr, /INCORRECT_SUCCESS|PRIVATE_|SyntaxError|Unexpected end/);
    return result.stdout;
  } finally {
    rmSync(cwd, { recursive: true, force: true });
  }
}

test('a valid diagnostic takes one GET and emits only normalized health', () => {
  const out = run([0, good]);
  assert.match(out, /attempts=1/);
  assert.match(out, /HEALTHY/);
  assert.doesNotMatch(out, /::warning/);
});

test('an interrupted GET is retried once even if the output file exists', () => {
  for (const body of ['', '{"PRIVATE_', good]) {
    const out = run([56, body], [0, good]);
    assert.match(out, /attempts=2/);
    assert.equal(out.match(/HEALTHY/g)?.length, 1);
  }
});

test('unusable payloads warn without aborting the subsequent mandatory proofs', () => {
  for (const response of [[56, good], [0, ''], [0, '{"PRIVATE_'], [0, '{"capabilities":[null]}'], [0, '{"ok":false,"capabilities":[]}']]) {
    const out = run(response);
    assert.match(out, /attempts=2/);
    assert.match(out, /::warning/);
    assert.doesNotMatch(out, /preflight_health/);
  }
});

test('HTTP rejection does not replay the request or parse its response', () => {
  const out = run([22, good]);
  assert.match(out, /attempts=1/);
  assert.match(out, /::warning/);
  assert.doesNotMatch(out, /preflight_health/);
});
