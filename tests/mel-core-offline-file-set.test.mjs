import test from 'node:test';
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

// Regression for imports satisfied only by the full checkout. This checks file
// completeness only. A network namespace and read-only mounts need the launcher.
test('offline suites run with only the files mounted by the preflight', () => {
  const root = fileURLToPath(new URL('../', import.meta.url));
  const launcher = readFileSync(join(root, 'scripts/run-mel-core-offline-preflight.mjs'), 'utf8');
  const list = launcher.match(/const files\s*=\s*\[([^\]]+)\]/)?.[1];
  assert.ok(list, 'missing offline file list');
  const files = Array.from(list.matchAll(/'([^']+)'/g), m => m[1]);
  const suites = files.filter(path => path.endsWith('.test.mjs'));
  assert.deepEqual(suites.sort(), [
    'tests/chatgpt-consultation.test.mjs',
    'tests/mel-core-isolation-preflight.test.mjs',
    'tests/mel-core-offline-routing.test.mjs',
  ]);
  const dir = mkdtempSync(join(tmpdir(), 'mel-core-offline-'));
  try {
    for (const file of files) {
      assert.match(file, /^(?:[\w-]+\/)*[\w-]+\.(?:m?js|test\.mjs|jsonc)$/);
      const target = join(dir, file);
      mkdirSync(dirname(target), { recursive: true });
      copyFileSync(join(root, file), target);
    }
    const env = { HOME: dir, TMPDIR: dir, TEMP: dir, TMP: dir };
    if (process.platform === 'win32') env.SystemRoot = process.env.SystemRoot;
    const run = spawnSync(process.execPath, ['--test', '--test-reporter=tap', ...suites], {
      cwd: dir, env, encoding: 'utf8', timeout: 30000, maxBuffer: 256 * 1024,
    });
    assert.ifError(run.error);
    assert.equal(run.status, 0, run.stderr + run.stdout);
    const total = Number(run.stdout.match(/^# tests (\d+)$/m)?.[1]);
    assert.ok(total >= 23);
    assert.equal(Number(run.stdout.match(/^# pass (\d+)$/m)?.[1]), total);
    for (const field of ['fail', 'cancelled', 'skipped', 'todo']) {
      assert.ok(run.stdout.split(/\r?\n/).includes('# ' + field + ' 0'), field);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
