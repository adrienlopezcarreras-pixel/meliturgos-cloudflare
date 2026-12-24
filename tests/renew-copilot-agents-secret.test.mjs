import test from 'node:test';
import assert from 'node:assert/strict';
import { renewCopilotAgentsSecret, runCli } from '../scripts/renew-copilot-agents-secret.mjs';

const authorization = 'Basic ' + Buffer.from('owner:primary-owner-password').toString('base64');
const credentialId = '123e4567-e89b-42d3-a456-426614174000';
const token = 'melcp_' + 'A'.repeat(43);

function response({
  status = 201,
  cacheControl = 'no-store',
  body = {
    ok: true, credential_id: credentialId, token,
    expires_at: Date.now() + 3600 * 1000,
    scope: 'companion:status'
  }
} = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'cache-control': cacheControl, 'content-type': 'application/json' }
  });
}

test('rotates through the owner-only D1 endpoint and sends the token only to the Agents secret writer', async () => {
  const calls = [];
  let stored = '';
  const result = await renewCopilotAgentsSecret({
    ttlSeconds: 3600,
    authorization,
    fetchImpl: async (url, options) => {
      calls.push({ url, options });
      return response();
    },
    setAgentsSecret: async value => { stored = value; }
  });

  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://meliturgos.adrien-lopezcarreras.workers.dev/api/permissions/v1/copilot-credentials/rotate');
  assert.equal(calls[0].options.method, 'POST');
  assert.equal(calls[0].options.redirect, 'error');
  assert.equal(calls[0].options.headers.authorization, authorization);
  assert.deepEqual(JSON.parse(calls[0].options.body), { ttl_seconds: 3600 });
  assert.equal(stored, 'Bearer ' + token);
  assert.equal(result.credential_id, credentialId);
  assert.ok(Number.isSafeInteger(result.expires_at));
  assert.ok(result.expires_at > Date.now());
  assert.ok(result.expires_at <= Date.now() + 3660 * 1000);
  assert.equal(result.scope, 'companion:status');
  assert.equal(Object.hasOwn(result, 'token'), false);
});

test('refuses non-owner auth, invalid TTL, redirect/cache errors, and malformed rotation responses before writing the secret', async () => {
  let writes = 0;
  const base = {
    ttlSeconds: 3600,
    authorization,
    setAgentsSecret: async () => { writes++; }
  };
  await assert.rejects(renewCopilotAgentsSecret({
    ...base, authorization: 'Bearer not-accepted',
    fetchImpl: async () => response()
  }), { code: 'COPILOT_CREDENTIAL_ROTATION_INPUT_INVALID' });
  await assert.rejects(renewCopilotAgentsSecret({
    ...base, ttlSeconds: 59, fetchImpl: async () => response()
  }), { code: 'COPILOT_CREDENTIAL_ROTATION_INPUT_INVALID' });
  await assert.rejects(renewCopilotAgentsSecret({
    ...base, fetchImpl: async () => response({ status: 403 })
  }), { code: 'COPILOT_CREDENTIAL_ROTATION_REJECTED' });
  await assert.rejects(renewCopilotAgentsSecret({
    ...base, fetchImpl: async () => response({ cacheControl: 'private' })
  }), { code: 'COPILOT_CREDENTIAL_ROTATION_REJECTED' });
  await assert.rejects(renewCopilotAgentsSecret({
    ...base,
    fetchImpl: async () => response({ body: { ok: true, token, credential_id: credentialId, scope: 'companion:control', expires_at: 9999999999 } })
  }), { code: 'COPILOT_CREDENTIAL_ROTATION_RESPONSE_INVALID' });
  for (const expires_at of [Math.floor(Date.now() / 1000) + 3600, Date.now() - 1, Date.now() + 3661 * 1000]) {
    await assert.rejects(renewCopilotAgentsSecret({
      ...base,
      fetchImpl: async () => response({ body: {
        ok: true, token, credential_id: credentialId, scope: 'companion:status', expires_at
      } })
    }), { code: 'COPILOT_CREDENTIAL_ROTATION_RESPONSE_INVALID' });
  }
  assert.equal(writes, 0);
});

test('real Broker rotation response can update the Agents secret and authenticates the new identity', async () => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const { maybeHandlePermissionBroker } = await import('../src/security/permission-broker.js');
  const { verifyCopilotCredential } = await import('../src/devices/companion-mcp-copilot-auth.js');
  const { timingSafeEqual } = await import('node:crypto');
  const original = crypto.subtle.timingSafeEqual;
  crypto.subtle.timingSafeEqual = (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b));
  const DB = sqliteD1();
  try {
    const env = {
      DB, MCP_RESOURCE_URL: 'https://mel.example/mcp',
      MELITURGOS_USER: 'owner', MELITURGOS_PASSWORD: 'primary-owner-password',
      COPILOT_MCP_D1_CREDENTIALS_ENABLED: 'true'
    };
    let stored;
    const result = await renewCopilotAgentsSecret({
      ttlSeconds: 3600, authorization,
      fetchImpl: (url, options) => maybeHandlePermissionBroker(new Request(url, options), env),
      setAgentsSecret: async value => { stored = value; }
    });
    const identity = await verifyCopilotCredential(new Request(env.MCP_RESOURCE_URL, {
      headers: { authorization: stored }
    }), env);
    assert.equal(identity.authenticated, true);
    assert.equal(identity.credentialId, result.credential_id);
    assert.equal(identity.credentialSource, 'd1');
    assert.ok(result.expires_at > Date.now());
    assert.ok(result.expires_at <= Date.now() + 3660 * 1000);
  } finally {
    DB.close();
    crypto.subtle.timingSafeEqual = original;
  }
});

test('does not expose the one-time token when the Agents secret write fails', async () => {
  await assert.rejects(renewCopilotAgentsSecret({
    ttlSeconds: 3600,
    authorization,
    fetchImpl: async () => response(),
    setAgentsSecret: async () => { throw new Error(token); }
  }), error => {
    assert.equal(error.code, 'GITHUB_AGENTS_SECRET_UPDATE_FAILED_AFTER_ROTATION');
    assert.equal(error.message.includes(token), false);
    return true;
  });
});

test('CLI preflights Agents access, keeps Broker auth out of gh, and never prints the new token', async () => {
  const ghCalls = [];
  const output = [];
  const result = await runCli({
    args: ['--owner-approved', '1'],
    environment: {
      PATH: '/usr/bin',
      HOME: '/tmp/copilot-secret-test',
      GH_TOKEN: 'gh-test-token',
      MEL_PERMISSION_BROKER_AUTHORIZATION: authorization
    },
    fetchImpl: async () => response(),
    runGh: (command, args, options) => {
      ghCalls.push({ command, args, options });
      return { status: 0 };
    },
    writeOutput: line => output.push(line)
  });

  assert.equal(ghCalls.length, 2);
  assert.deepEqual(ghCalls[0].args, ['secret', 'list', '--app', 'agents', '--repo', 'adrienlopezcarreras-pixel/meliturgos-cloudflare']);
  assert.deepEqual(ghCalls[1].args, ['secret', 'set', 'COPILOT_MCP_AUTHORIZATION', '--app', 'agents', '--repo', 'adrienlopezcarreras-pixel/meliturgos-cloudflare']);
  assert.equal(ghCalls[1].options.input, 'Bearer ' + token);
  assert.equal(Object.hasOwn(ghCalls[0].options.env, 'MEL_PERMISSION_BROKER_AUTHORIZATION'), false);
  assert.equal(Object.hasOwn(ghCalls[1].options.env, 'MEL_PERMISSION_BROKER_AUTHORIZATION'), false);
  assert.deepEqual(result, JSON.parse(output[0]));
  assert.equal(output.length, 1);
  assert.equal(output[0].includes(token), false);
  assert.equal(output[0].includes(authorization), false);
});

test('CLI does not rotate D1 when GitHub Agents secret access preflight fails', async () => {
  let requests = 0;
  const ghCalls = [];
  await assert.rejects(runCli({
    args: ['--owner-approved', '24'],
    environment: { MEL_PERMISSION_BROKER_AUTHORIZATION: authorization },
    fetchImpl: async () => { requests++; return response(); },
    runGh: (command, args) => {
      ghCalls.push(args);
      return { status: 1 };
    },
    writeOutput: () => assert.fail('failure must not look successful')
  }), { code: 'GITHUB_AGENTS_SECRET_ACCESS_REQUIRED' });
  assert.equal(ghCalls.length, 1);
  assert.equal(requests, 0);
});
