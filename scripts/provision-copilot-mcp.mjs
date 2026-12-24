import { randomBytes, randomUUID, createHash } from 'node:crypto';
import { spawnSync } from 'node:child_process';

const repository = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
const audience = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const [action, confirmation, hoursArg] = process.argv.slice(2);
if (confirmation !== '--owner-approved' ||
    !((action === 'create' && /^[1-9][0-9]*$/.test(hoursArg || '') &&
      Number(hoursArg) <= 168 && process.argv.length === 5) ||
      (action === 'revoke' && process.argv.length === 4))) {
  console.error('Usage: node scripts/provision-copilot-mcp.mjs create --owner-approved <1-168 hours> | revoke --owner-approved');
  process.exit(1);
}

function setSecret(name, app, value) {
  const result = spawnSync('gh', ['secret', 'set', name, '--app', app, '--repo', repository], {
    input: value, encoding: 'utf8', stdio: ['pipe', 'pipe', 'pipe']
  });
  if (result.error || result.status !== 0) throw new Error('SECRET_UPDATE_FAILED_' + app.toUpperCase());
}

const token = action === 'create' ? 'melcp_' + randomBytes(32).toString('base64url') : '';
const record = {
  enabled: action === 'create',
  revoked: action !== 'create',
  audience,
  scope: 'companion:status',
  expires_at: action === 'create' ? Math.floor(Date.now() / 1000) + Number(hoursArg) * 3600 : 0,
  sha256: action === 'create' ? createHash('sha256').update(token).digest('hex') : '0'.repeat(64),
  ...(action === 'create' ? { credential_id: randomUUID() } : {})
};
try {
  setSecret('COPILOT_MCP_CREDENTIAL', 'actions', JSON.stringify(record));
  if (action === 'create') {
    setSecret('COPILOT_MCP_AUTHORIZATION', 'agents', 'Bearer ' + token);
    console.log('Legacy credential provisioned; an owner-approved canonical release is still required. No token was displayed.');
  } else {
    console.log('Legacy static credential revocation staged; Agents authorization was not changed. An owner-approved canonical release is still required.');
  }
} catch (error) {
  console.error(error.message + ': updates may be partial; repeat the entire operation and complete the approved release.');
  process.exitCode = 1;
}
