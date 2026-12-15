import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdtempSync, rmSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const workflow = file => readFileSync(new URL('../../.github/workflows/' + file, import.meta.url), 'utf8').replace(/\r\n/g, '\n');
function embedded(source, marker) {
  const block = source.split("<<'" + marker + "'\n").at(-1).split('\n          ' + marker + '\n')[0];
  return block.split('\n').map(line => line.replace(/^ {10}/, '')).join('\n');
}
function fixture(files, action) {
  const cwd = mkdtempSync(join(tmpdir(), 'mel-oauth-proof-'));
  try {
    for (const [name, value] of Object.entries(files)) writeFileSync(join(cwd, name), JSON.stringify(value));
    return action(cwd);
  } finally { rmSync(cwd, { recursive: true, force: true }); }
}
const table = [{ results: [{ name: 'mel_oauth_tokens' }] }];
const metadata = ids => [{ results: ids.map(connector_id => ({ connector_id, token_rows: 1, updated_at: 1 })) }];

test('OAuth proof SQL only reads app and token metadata, not encrypted credential values', () => {
  for (const [file, ids] of [
    ['gen2-33-google-oauth-proof.yml', ['oauth-app-google']],
    ['gen2-37-native-mail-oauth-proof.yml', ['oauth-app-microsoft', 'oauth-app-yahoo']],
  ]) {
    const source = workflow(file);
    const query = source.split('\n').find(line => line.includes('SELECT connector_id,COUNT(*)'));
    assert.ok(query);
    for (const id of ids) assert.ok(query.includes("'" + id + "'"));
    assert.doesNotMatch(query, /envelope_json|access_token|refresh_token|client_secret/);
    assert.match(source, /live_api_probe_performed/);
  }
});

test('native mail production proof distinguishes stored configuration from a verified live connection', () => {
  const source = workflow('gen2-37-native-mail-oauth-proof.yml');
  const code = embedded(source, 'NODE');
  for (const ids of [[], ['oauth-app-microsoft', 'microsoft-mail'], ['oauth-app-yahoo']]) {
    const result = fixture({
      'worker-secrets.raw.json': [],
      'worker-binding-presence.json': {},
      'oauth-table.raw.json': table,
      'native-mail-token-metadata.raw.json': metadata(ids),
    }, cwd => {
      const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { cwd, encoding: 'utf8',
        env: { ...process.env, GITHUB_STEP_SUMMARY: '', GITHUB_SHA: 'fixture' } });
      assert.equal(run.status, 0, run.stderr);
      return JSON.parse(readFileSync(join(cwd, 'gen2-37-native-mail-oauth-proof.json'), 'utf8'));
    });
    assert.equal(result.live_api_probe_performed, false);
    for (const [provider, id] of [['microsoft', 'microsoft-mail'], ['yahoo', 'yahoo-mail']]) {
      const stored = ids.includes('oauth-app-' + provider);
      assert.equal(result.applications[provider].stored_app_config_present, stored);
      assert.equal(result.applications[provider].stored_app_config_verified, false);
      assert.equal(result.status[id], stored ? 'STORED_APP_CONFIG_PRESENT_REQUIRES_RUNTIME_PROBE' : 'BLOCKED_APP_CREDENTIALS_MISSING');
    }
  }
});

test('Google production proof distinguishes stored configuration from missing configuration', () => {
  const source = workflow('gen2-33-google-oauth-proof.yml');
  const code = embedded(source, 'PY');
  const python = ['python3', 'python', 'py'].find(exe => spawnSync(exe, ['--version'], {encoding:'utf8'}).status === 0);
  assert.ok(python, 'Python required for the Google proof fixture');
  for (const stored of [false, true]) {
    const result = fixture({
      'worker-secrets.raw.json': ['MEL_BACKUP_ENCRYPTION_KEY_ID','MEL_BACKUP_ENCRYPTION_KEY_B64'],
      'oauth-table.raw.json': table,
      'oauth-token-metadata.raw.json': metadata(stored ? ['gmail', 'oauth-app-google'] : ['gmail']),
    }, cwd => {
      const run = spawnSync(python, ['-c', code], { cwd, encoding:'utf8',
        env: { ...process.env, GITHUB_STEP_SUMMARY:'', GITHUB_SHA:'fixture' } });
      assert.equal(run.status, 0, run.stderr);
      return JSON.parse(readFileSync(join(cwd, 'gen2-33-google-oauth-proof.json'), 'utf8'));
    });
    assert.equal(result.oauth_app_ready, false);
    assert.equal(result.stored_app_config_present, stored);
    assert.equal(result.stored_app_config_verified, false);
    assert.equal(result.live_api_probe_performed, false);
    assert.equal(result.connected_count, 1);
    assert.equal(result.status, stored ? 'STORED_APP_CONFIG_PRESENT_REQUIRES_RUNTIME_PROBE' : 'BLOCKED_HUMAN_OAUTH_APP_CREDENTIALS_MISSING');
  }
});
