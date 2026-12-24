import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, writeFileSync, readFileSync, unlinkSync, rmdirSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';

test('provisioning sends the matching digest and authorization through stdin without printing the token', t => {
  const dir = mkdtempSync(join(tmpdir(), 'mel-mcp-provision-test-'));
  const executable = join(dir, 'gh');
  const actionsFile = join(dir, 'actions.json');
  const agentDigestFile = join(dir, 'agent-digest');
  t.after(() => {
    for (const path of [executable, actionsFile, agentDigestFile]) {
      try { unlinkSync(path); } catch (error) { if (error.code !== 'ENOENT') throw error; }
    }
    rmdirSync(dir);
  });
  writeFileSync(executable, `#!${process.execPath}
const fs = require('node:fs');
const crypto = require('node:crypto');
const value = fs.readFileSync(0, 'utf8');
const args = process.argv.slice(2);
if (args[2] === 'COPILOT_MCP_CREDENTIAL' && args[4] === 'actions') {
  fs.writeFileSync(process.env.ACTIONS_FILE, value);
} else if (args[2] === 'COPILOT_MCP_AUTHORIZATION' && args[4] === 'agents') {
  if (!/^Bearer melcp_[A-Za-z0-9_-]{43}$/.test(value) && value !== 'Bearer disabled') process.exit(2);
  fs.writeFileSync(process.env.AGENT_DIGEST_FILE, crypto.createHash('sha256').update(value.slice(7)).digest('hex'));
} else process.exit(2);
`, { mode: 0o700 });
  const env = { ...process.env, PATH: dir + ':' + process.env.PATH, ACTIONS_FILE: actionsFile, AGENT_DIGEST_FILE: agentDigestFile };
  const script = new URL('../scripts/provision-copilot-mcp.mjs', import.meta.url).pathname;
  const run = (...args) => spawnSync(process.execPath, [script, ...args], { env, encoding: 'utf8' });
  const created = run('create', '--owner-approved', '24');
  assert.equal(created.status, 0, created.stderr);
  const record = JSON.parse(readFileSync(actionsFile, 'utf8'));
  const createdAgentDigest = readFileSync(agentDigestFile, 'utf8');
  assert.equal(record.sha256, createdAgentDigest);
  assert.equal(record.enabled, true);
  assert.equal(record.revoked, false);
  assert.match(record.credential_id, /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  assert.doesNotMatch(created.stdout + created.stderr, /melcp_[A-Za-z0-9_-]{43}/);
  const revoked = run('revoke', '--owner-approved');
  assert.equal(revoked.status, 0, revoked.stderr);
  assert.equal(JSON.parse(readFileSync(actionsFile, 'utf8')).revoked, true);
  assert.equal(readFileSync(agentDigestFile, 'utf8'), createdAgentDigest);
  assert.match(revoked.stdout, /Agents authorization was not changed/);
  assert.notEqual(run('create', '--owner-approved', '169').status, 0);
  assert.notEqual(run('create', '--not-approved', '24').status, 0);
});
