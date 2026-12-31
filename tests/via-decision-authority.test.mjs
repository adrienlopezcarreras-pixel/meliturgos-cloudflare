import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, realpathSync, readFileSync, existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { openViaAuthority } from '../tools/via-one/via-decision-authority.mjs';

const cli = fileURLToPath(new URL('../tools/via-one/via-decision-authority.mjs', import.meta.url));
test('the console cannot choose a policy, issue a mandate, sign or change the Windows configuration', () => {
  for (const file of [cli, new URL('../tools/via-one/via-decision-register.mjs', import.meta.url)]) {
    const source = readFileSync(file, 'utf8');
    assert.doesNotMatch(source, /child_process|process\.env|fetch\(|createPrivateKey|generateKeyPair|\bsign\(|windows-signing-|HKEY_LOCAL_MACHINE/);
  }
  for (const action of ['MANDATE', 'FAVOURABLE', 'REVOKE', '--key', 'inspect']) {
    const result = spawnSync(process.execPath, [cli, action, 'private-name', 'dossier', 'host', 'report'],
      { encoding: 'utf8', timeout: 10000 });
    assert.equal(result.status, 2);
    assert.deepEqual(JSON.parse(result.stdout), { state: 'UNAVAILABLE',
      signing_authorized: false, release_authorized: false, activation_authorized: false });
    assert.ok(!result.stdout.includes('private-name'));
  }
});

test('missing host, wrong dossier and a documentary snapshot cannot start a real case', t => {
  const directory = realpathSync.native(mkdtempSync(join(tmpdir(), 'via-authority-')));
  t.after(() => rmSync(directory, { recursive: true, force: true }));
  const path = join(directory, 'pending.sqlite');
  const reportPath = join(directory, 'empty.json');
  writeFileSync(reportPath, JSON.stringify({ case_id: 'a'.repeat(48) }));
  for (const hostPath of [undefined, 'not-a-host', join(directory,'missing')]) {
    assert.throws(() => openViaAuthority({ directory, reportPath, hostPath, path, create: true,
      currentPolicy() { assert.fail('no operator call on incomplete evidence'); } }),
    /VIA_AUTHORITY_CASE|VIA_EVIDENCE_INVALID/);
    assert.equal(existsSync(path), false);
  }
});

test('the register never writes inside the evidence tree or single-file host stage', t => {
  const root = realpathSync.native(mkdtempSync(join(tmpdir(), 'via-authority-paths-')));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const directory = join(root, 'evidence'), stage = join(root, 'stage');
  const dirs = [directory, stage, join(directory, 'files'), join(stage, 'nested')];
  for (const dir of dirs) mkdirSync(dir);
  for (const parent of dirs) {
    const path = join(parent, 'case.sqlite');
    assert.throws(() => openViaAuthority({ directory, hostPath: join(stage, 'host.exe'),
      reportPath: join(root, 'unused'), path, create: true }), /VIA_AUTHORITY_CASE/);
    assert.equal(existsSync(path), false);
  }
});
