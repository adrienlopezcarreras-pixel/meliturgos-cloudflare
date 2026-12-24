import { spawnSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const REPOSITORY = 'adrienlopezcarreras-pixel/meliturgos-cloudflare';
const ROTATE_URL = 'https://meliturgos.adrien-lopezcarreras.workers.dev/api/permissions/v1/copilot-credentials/rotate';
const CREDENTIAL_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/;
const TOKEN = /^melcp_[A-Za-z0-9_-]{43}$/;

function failure(code) {
  return Object.assign(new Error(code), { code });
}

function validAuthorization(value) {
  return typeof value === 'string' &&
    /^Basic [A-Za-z0-9+/]{8,4092}={0,2}$/.test(value);
}

export async function renewCopilotAgentsSecret({
  ttlSeconds,
  authorization,
  fetchImpl = fetch,
  setAgentsSecret
}) {
  if (!Number.isSafeInteger(ttlSeconds) || ttlSeconds < 3600 || ttlSeconds > 30 * 24 * 3600 ||
      !validAuthorization(authorization) || typeof setAgentsSecret !== 'function') {
    throw failure('COPILOT_CREDENTIAL_ROTATION_INPUT_INVALID');
  }

  let response;
  try {
    response = await fetchImpl(ROTATE_URL, {
      method: 'POST',
      redirect: 'error',
      headers: {
        authorization,
        'content-type': 'application/json',
        accept: 'application/json'
      },
      body: JSON.stringify({ ttl_seconds: ttlSeconds })
    });
  } catch {
    throw failure('COPILOT_CREDENTIAL_ROTATION_REQUEST_FAILED');
  }
  if (!response?.ok || response.status !== 201 ||
      !String(response.headers?.get?.('cache-control') || '').toLowerCase().includes('no-store')) {
    throw failure('COPILOT_CREDENTIAL_ROTATION_REJECTED');
  }

  let issued;
  try { issued = await response.json(); }
  catch { throw failure('COPILOT_CREDENTIAL_ROTATION_RESPONSE_INVALID'); }
  const nowSeconds = Math.floor(Date.now() / 1000);
  if (issued?.ok !== true || !CREDENTIAL_ID.test(issued.credential_id || '') ||
      !TOKEN.test(issued.token || '') || issued.scope !== 'companion:status' ||
      !Number.isSafeInteger(issued.expires_at) ||
      issued.expires_at <= nowSeconds ||
      issued.expires_at > nowSeconds + ttlSeconds + 60) {
    throw failure('COPILOT_CREDENTIAL_ROTATION_RESPONSE_INVALID');
  }

  try {
    await setAgentsSecret('Bearer ' + issued.token);
  } catch {
    throw failure('GITHUB_AGENTS_SECRET_UPDATE_FAILED_AFTER_ROTATION');
  }
  return {
    credential_id: issued.credential_id,
    expires_at: issued.expires_at,
    scope: issued.scope
  };
}

function githubCliEnvironment(source = process.env) {
  const allowed = [
    'PATH', 'HOME', 'USERPROFILE', 'XDG_CONFIG_HOME', 'GH_CONFIG_DIR',
    'GH_TOKEN', 'GITHUB_TOKEN', 'GH_ENTERPRISE_TOKEN', 'GITHUB_ENTERPRISE_TOKEN',
    'GH_HOST'
  ];
  return Object.fromEntries(allowed
    .filter(name => typeof source[name] === 'string')
    .map(name => [name, source[name]]));
}

function setSecretWithGh(value, runGh, sourceEnvironment) {
  const result = runGh('gh', [
    'secret', 'set', 'COPILOT_MCP_AUTHORIZATION',
    '--app', 'agents', '--repo', REPOSITORY
  ], {
    input: value,
    encoding: 'utf8',
    env: githubCliEnvironment(sourceEnvironment),
    stdio: ['pipe', 'ignore', 'ignore']
  });
  if (result.error || result.status !== 0) {
    throw failure('GITHUB_AGENTS_SECRET_UPDATE_FAILED');
  }
}

function preflightGitHubSecrets(runGh, sourceEnvironment) {
  const result = runGh('gh', [
    'secret', 'list', '--app', 'agents', '--repo', REPOSITORY
  ], {
    encoding: 'utf8',
    env: githubCliEnvironment(sourceEnvironment),
    stdio: ['ignore', 'ignore', 'ignore']
  });
  if (result.error || result.status !== 0) {
    throw failure('GITHUB_AGENTS_SECRET_ACCESS_REQUIRED');
  }
}

export async function runCli({
  args,
  environment = process.env,
  fetchImpl = fetch,
  runGh = spawnSync,
  writeOutput = console.log
}) {
  const [confirmation, hoursText] = args;
  if (confirmation !== '--owner-approved' || !/^[1-9][0-9]*$/.test(hoursText || '') ||
      Number(hoursText) > 720 || args.length !== 2) {
    throw failure('Usage: node scripts/renew-copilot-agents-secret.mjs --owner-approved <1-720 hours>');
  }
  const authorization = environment.MEL_PERMISSION_BROKER_AUTHORIZATION;
  if (!validAuthorization(authorization)) {
    throw failure('MEL_PERMISSION_BROKER_AUTHORIZATION_REQUIRED');
  }

  preflightGitHubSecrets(runGh, environment);
  const result = await renewCopilotAgentsSecret({
    ttlSeconds: Number(hoursText) * 3600,
    authorization,
    fetchImpl,
    setAgentsSecret: value => setSecretWithGh(value, runGh, environment)
  });
  const summary = {
    updated: true,
    credential_id: result.credential_id,
    expires_at: result.expires_at,
    scope: result.scope,
    token_displayed: false
  };
  writeOutput(JSON.stringify(summary));
  return summary;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli({ args: process.argv.slice(2) }).catch(error => {
    console.error(error?.code || 'COPILOT_CREDENTIAL_ROTATION_FAILED');
    process.exitCode = 1;
  });
}
