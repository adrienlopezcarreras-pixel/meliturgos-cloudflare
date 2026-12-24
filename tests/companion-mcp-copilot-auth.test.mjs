import test from 'node:test';
import assert from 'node:assert/strict';
import { timingSafeEqual } from 'node:crypto';
import { verifyCopilotCredential } from '../src/devices/companion-mcp-copilot-auth.js';
import { handleAuthenticatedCompanionMcp } from '../src/devices/companion-mcp-integration.js';

// Workers provides this Web Crypto extension; Node's Web Crypto does not.
crypto.subtle.timingSafeEqual = (a, b) => timingSafeEqual(Buffer.from(a), Buffer.from(b));

const resource = 'https://mel.example/mcp';
const token = 'melcp_' + 'A'.repeat(43);
const digest = Buffer.from(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(token))).toString('hex');
const credential = {
  sha256: digest, audience: resource, expires_at: Math.floor(Date.now() / 1000) + 3600,
  scope: 'companion:status', enabled: true, revoked: false
};
const config = {
  MCP_RESOURCE_URL: resource,
  COPILOT_MCP_CREDENTIAL: JSON.stringify(credential)
};
function req(name = 'tools/list', params, authorization = 'Bearer ' + token, url = resource) {
  return new Request(url, {
    method: 'POST', headers: { authorization, 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: name, ...(params ? { params } : {}) })
  });
}
const mutate = value => ({ ...config, COPILOT_MCP_CREDENTIAL: JSON.stringify({ ...credential, ...value }) });

test('dedicated credential is opt-in, expiring, audience and scope bound, and revocable', async () => {
  assert.deepEqual(await verifyCopilotCredential(req(), config), {
    authenticated: true, owner: true, scopes: ['companion:status']
  });
  assert.equal((await verifyCopilotCredential(req(), {
    ...config, COPILOT_MCP_LEGACY_CREDENTIAL_ENABLED: 'false'
  })).authenticated, false);
  for (const [request, env] of [
    [req(), { ...config, COPILOT_MCP_CREDENTIAL: undefined }],
    [req(), mutate({ enabled: false })],
    [req(), mutate({ enabled: undefined })],
    [req(), { ...config, COPILOT_MCP_CREDENTIAL: '{' }],
    [req(), mutate({ revoked: true })],
    [req(), mutate({ revoked: undefined })],
    [req(), mutate({ expires_at: Math.floor(Date.now() / 1000) })],
    [req(), mutate({ expires_at: 'never' })],
    [req(), mutate({ audience: 'https://other.example/mcp' })],
    [req('tools/list', null, 'Bearer ' + token, resource + '?extra=1'), config],
    [req(), mutate({ scope: 'companion:control' })],
    [req(), mutate({ scope: 'companion:status companion:control' })],
    [req(), mutate({ sha256: '0'.repeat(64) })],
    [req('tools/list', null, 'Bearer melcp_' + 'B'.repeat(43)), config],
    [req('tools/list', null, 'Bearer malformed'), config]
  ]) {
    assert.equal((await verifyCopilotCredential(request, env)).authenticated, false);
  }
});

test('service identity can call only the status tool, even with other features enabled', async () => {
  const env = {
    ...config, COMPANION_MCP_POWERSHELL_ENABLED: 'true', MEL_CAPABILITY_MCP_ENABLED: 'true',
    DB: { prepare: () => ({ all: async () => ({ results: [] }) }) }
  };
  const noOAuth = async () => { throw new Error('OAuth must not be used'); };
  const listed = await handleAuthenticatedCompanionMcp(req(), env, noOAuth);
  assert.deepEqual((await listed.json()).result.tools.map(tool => tool.name), ['mel_companion_status']);
  const status = await handleAuthenticatedCompanionMcp(req('tools/call', { name: 'mel_companion_status', arguments: {} }), env, noOAuth);
  assert.equal(status.status, 200);
  assert.deepEqual(JSON.parse((await status.json()).result.content[0].text).devices, []);
  for (const name of ['mel_act', 'mel_observe', 'mel_await', 'mel_halt', 'mel_companion_powershell_exec',
    'mel_companion_powershell_wait', 'mel_companion_request_powershell_consent', 'echo']) {
    const response = await handleAuthenticatedCompanionMcp(req('tools/call', { name, arguments: {} }), env, noOAuth);
    assert.equal(response.status, 403, name);
  }
});

test('invalid dedicated tokens never fall through to OAuth, and OAuth stays independent', async () => {
  let oauthCalls = 0;
  const oauth = async () => {
    oauthCalls++;
    return { authenticated: true, owner: true, scopes: ['companion:status', 'companion:control'] };
  };
  const denied = await handleAuthenticatedCompanionMcp(req(), mutate({ revoked: true }), oauth);
  assert.equal(denied.status, 401);
  assert.equal(oauthCalls, 0);
  const allowed = await handleAuthenticatedCompanionMcp(req('tools/list', null, 'Bearer oauth-token'), {
    ...config, COPILOT_MCP_LEGACY_CREDENTIAL_ENABLED: 'false'
  }, oauth, {
    observe() {}, act() {}, awaitProposal() {}, halt() {}
  });
  assert.equal(oauthCalls, 1);
  assert.ok((await allowed.json()).result.tools.some(tool => tool.name === 'mel_act'));
});

test('service authentication audit does not contain bearer credentials', async () => {
  const entries = [];
  const original = console.info;
  console.info = value => entries.push(value);
  try {
    await handleAuthenticatedCompanionMcp(req(), config);
    await handleAuthenticatedCompanionMcp(req(), mutate({ revoked: true }));
  } finally {
    console.info = original;
  }
  assert.deepEqual(entries.map(value => JSON.parse(value).outcome), ['accepted', 'denied']);
  assert.ok(entries.every(value => !value.includes(token) && !value.includes(digest)));
});

test('owner rotates and revokes a D1 status credential without changing Worker configuration', async () => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const { maybeHandlePermissionBroker } = await import('../src/security/permission-broker.js');
  const DB = sqliteD1();
  try {
    const env = { ...config, DB, MELITURGOS_USER: 'owner', MELITURGOS_PASSWORD: 'test-password',
      COPILOT_MCP_D1_CREDENTIALS_ENABLED: 'true' };
    const auth = 'Basic ' + Buffer.from('owner:test-password').toString('base64');
    const post = (path, body = {}, settings = env, authorization = auth) => maybeHandlePermissionBroker(new Request('https://mel.example/api/permissions/v1/' + path, {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: JSON.stringify(body)
    }), settings);
    const rotate = (settings = env) => post('copilot-credentials/rotate', { ttl_seconds: 86400 }, settings);
    assert.equal((await rotate({ ...env, COPILOT_MCP_D1_CREDENTIALS_ENABLED: 'false' })).status, 403);
    assert.equal((await post('copilot-credentials/rotate', { ttl_seconds: 0 })).status, 400);
    assert.equal((await post('copilot-credentials/rotate', { ttl_seconds: 86400 }, env, 'Bearer bad')).status, 401);
    const secondary = { ...env, MEL_PERMISSION_SECONDARY_USER: 'other', MEL_PERMISSION_SECONDARY_OWNER_ID: 'other-owner',
      MEL_PERMISSION_SECONDARY_PASSWORD: 'secondary-password-'.repeat(3), MEL_PERMISSION_SECONDARY_DEVICE_IDS: 'other-device' };
    const secondaryAuth = 'Basic ' + Buffer.from('other:' + secondary.MEL_PERMISSION_SECONDARY_PASSWORD).toString('base64');
    assert.equal((await post('copilot-credentials/rotate', { ttl_seconds: 86400 }, secondary, secondaryAuth)).status, 403);
    const { default: worker } = await import('../src/index.js');
    const workerRequest = authorization => new Request('https://mel.example/api/permissions/v1/copilot-credentials/rotate', {
      method: 'POST', headers: { authorization, 'content-type': 'application/json' },
      body: JSON.stringify({ ttl_seconds: 86400 })
    });
    assert.equal((await worker.fetch(workerRequest(secondaryAuth), secondary, {})).status, 403);
    const crossSite = new Request('https://mel.example/api/permissions/v1/copilot-credentials/rotate', {
      method: 'POST', headers: { authorization: auth, origin: 'https://other.example', 'content-type': 'application/json' },
      body: JSON.stringify({ ttl_seconds: 86400 })
    });
    assert.equal((await worker.fetch(crossSite, env, {})).status, 403);
    const issued = await worker.fetch(workerRequest(auth), env, {});
    assert.equal(issued.status, 201);
    assert.equal(issued.headers.get('cache-control'), 'no-store');
    const first = await issued.json();
    assert.match(first.token, /^melcp_[A-Za-z0-9_-]{43}$/);
    const call = (value, name = 'tools/list', params, settings = env) => handleAuthenticatedCompanionMcp(
      req(name, params, 'Bearer ' + value), settings, async () => { throw new Error('OAuth must not be used'); }
    );
    const list = await call(first.token);
    assert.deepEqual((await list.json()).result.tools.map(tool => tool.name), ['mel_companion_status']);
    const legacyDisabled = { ...env, COPILOT_MCP_LEGACY_CREDENTIAL_ENABLED: 'false' };
    assert.equal((await call(token, 'tools/list', undefined, legacyDisabled)).status, 401);
    assert.equal((await call(first.token, 'tools/list', undefined, legacyDisabled)).status, 200);
    const fullWorkerList = await worker.fetch(req('tools/list', null, 'Bearer ' + first.token),
      { ...env, COMPANION_MCP_HTTP_ENABLED: 'true' }, {});
    assert.deepEqual((await fullWorkerList.json()).result.tools.map(tool => tool.name), ['mel_companion_status']);
    assert.equal((await call(first.token, 'tools/call', { name: 'mel_companion_powershell_exec', arguments: {} })).status, 403);
    const elevated = { ...env, COMPANION_MCP_POWERSHELL_ENABLED: 'true', COPILOT_MCP_GUARDED_EXEC_ENABLED: 'true' };
    const execAttempt = await handleAuthenticatedCompanionMcp(req('tools/call', {
      name: 'mel_companion_powershell_exec', arguments: {}
    }, 'Bearer ' + first.token), elevated, async () => { throw new Error('OAuth must not be used'); });
    assert.equal(execAttempt.status, 403);
    const rotated = await (await rotate()).json();
    assert.notEqual(rotated.token, first.token);
    assert.equal((await call(first.token)).status, 401);
    assert.equal((await call(rotated.token)).status, 200);
    await DB.prepare('UPDATE copilot_status_credentials SET expires_at=? WHERE credential_id=?')
      .bind(Date.now() - 1, rotated.credential_id).run();
    assert.equal((await call(rotated.token)).status, 401);
    const live = await (await rotate()).json();
    assert.equal((await verifyCopilotCredential(req('tools/list', null, 'Bearer ' + live.token), {
      ...env, DB: { prepare() { throw new Error('unavailable'); } }
    })).authenticated, false);
    const revoked = await post('copilot-credentials/' + live.credential_id + '/revoke', {},
      { ...env, COPILOT_MCP_D1_CREDENTIALS_ENABLED: 'false' });
    assert.equal(revoked.status, 200);
    assert.equal((await call(live.token)).status, 401);
    assert.equal((await post('copilot-credentials/' + live.credential_id + '/revoke')).status, 200);
    assert.equal((await verifyCopilotCredential(req(), env)).authenticated, true, 'legacy identity remains independent');
    const audit = JSON.stringify((await DB.prepare('SELECT * FROM permission_audit').all()).results);
    const records = JSON.stringify((await DB.prepare('SELECT * FROM copilot_status_credentials').all()).results);
    assert.equal([first.token, rotated.token, live.token].some(value => audit.includes(value)), false);
    assert.equal([first.token, rotated.token, live.token].some(value => records.includes(value)), false);
  } finally { DB.close(); }
});

test('Copilot observation is heartbeat-only, exact-device, SHA-bound, and revoked through D1', async () => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const { maybeHandlePermissionBroker } = await import('../src/security/permission-broker.js');
  const DB = sqliteD1();
  const previousSha = globalThis.MEL_DEPLOYED_GIT_SHA;
  const sha = 'a'.repeat(40);
  const deviceId = 'windows-observe-01';
  const now = Date.now();
  globalThis.MEL_DEPLOYED_GIT_SHA = sha;
  try {
    const env = {
      MCP_RESOURCE_URL: resource, DB, MELITURGOS_USER: 'owner', MELITURGOS_PASSWORD: 'test-password',
      MEL_PERMISSION_OWNER_ID: 'owner', COPILOT_MCP_D1_CREDENTIALS_ENABLED: 'true',
      COPILOT_MCP_GUARDED_OBSERVE_ENABLED: 'true', COMPANION_MCP_DESKTOP_ENABLED: 'true'
    };
    const authorization = 'Basic ' + Buffer.from('owner:test-password').toString('base64');
    const broker = (path, body = {}, method = 'POST', settings = env) => maybeHandlePermissionBroker(
      new Request('https://mel.example/api/permissions/v1/' + path, {
        method, headers: { authorization, 'content-type': 'application/json' },
        ...(method === 'POST' ? { body: JSON.stringify(body) } : {})
      }), settings
    );
    const issued = await (await broker('copilot-credentials/rotate', { ttl_seconds: 3600 })).json();
    assert.match(issued.token, /^melcp_/);
    await DB.prepare(`CREATE TABLE computer_devices (
      id TEXT PRIMARY KEY, token_hash TEXT NOT NULL, name TEXT NOT NULL, platform TEXT NOT NULL,
      capabilities TEXT NOT NULL, allowed_apps TEXT NOT NULL, halted INTEGER NOT NULL,
      created_at INTEGER NOT NULL, last_seen_at INTEGER NOT NULL, metadata TEXT NOT NULL
    )`).run();
    await DB.prepare(`INSERT INTO computer_devices VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(
      deviceId, 'not-used-by-observer', 'Approved Windows PC', 'windows', '[]', '[]', 0,
      now - 1000, now, JSON.stringify({
        remote_access_enabled: true, engine_heartbeat_at: now, windows_session_id: 1,
        windows_interactive: true, screen: { width: 1920, height: 1080 }, user: 'owner',
        ui_event_history: {
          observation_surface: 'express', ui_event_epoch: 'b'.repeat(32),
          ui_events: [{ sequence: 1, kind: 'foreground', title: 'must-not-be-returned' }],
          received_at: now
        }
      })
    ).run();
    const grantObserveResponse = await maybeHandlePermissionBroker(new Request('https://mel.example/api/permissions/v1/grants', {
      method: 'POST', headers: { authorization, 'content-type': 'application/json', 'idempotency-key': 'observe-grant-key-0001' },
      body: JSON.stringify({ scope: `companion:copilot:observe:${sha}`, resource: deviceId, device_id: deviceId, ttl_seconds: 1800 })
    }), env);
    assert.equal(grantObserveResponse.status, 201);
    const observeGrant = (await grantObserveResponse.json()).grant;
    const permanentObserveGrant = await maybeHandlePermissionBroker(new Request('https://mel.example/api/permissions/v1/grants', {
      method: 'POST', headers: { authorization, 'content-type': 'application/json', 'idempotency-key': 'observe-permanent-key-01' },
      body: JSON.stringify({ scope: `companion:copilot:observe:${sha}`, resource: deviceId, device_id: deviceId, until_revoked: true })
    }), env);
    assert.equal(permanentObserveGrant.status, 400);
    assert.equal((await permanentObserveGrant.json()).code, 'PERMISSION_TTL_OUT_OF_RANGE');
    const credentialGrantResponse = await maybeHandlePermissionBroker(new Request('https://mel.example/api/permissions/v1/grants', {
      method: 'POST', headers: { authorization, 'content-type': 'application/json', 'idempotency-key': 'observe-credential-key-01' },
      body: JSON.stringify({ scope: 'companion:copilot:credential', resource: issued.credential_id, device_id: issued.credential_id, ttl_seconds: 1800 })
    }), env);
    assert.equal(credentialGrantResponse.status, 201);
    const credentialGrant = (await credentialGrantResponse.json()).grant;
    const call = (toolName, args, settings = env) => handleAuthenticatedCompanionMcp(
      req('tools/call', { name: toolName, arguments: args }, 'Bearer ' + issued.token),
      settings, async () => { throw new Error('OAuth must not be used'); }
    );
    const listed = await handleAuthenticatedCompanionMcp(req('tools/list', null, 'Bearer ' + issued.token), env, async () => {
      throw new Error('OAuth must not be used');
    });
    const names = (await listed.json()).result.tools.map(tool => tool.name).sort();
    assert.deepEqual(names, ['mel_companion_status', 'mel_observe']);
    const disabled = await handleAuthenticatedCompanionMcp(
      req('tools/list', null, 'Bearer ' + issued.token),
      { ...env, COPILOT_MCP_GUARDED_OBSERVE_ENABLED: 'false' },
      async () => { throw new Error('OAuth must not be used'); }
    );
    assert.deepEqual((await disabled.json()).result.tools.map(tool => tool.name), ['mel_companion_status']);
    const disabledCall = await handleAuthenticatedCompanionMcp(
      req('tools/call', { name: 'mel_observe', arguments: {
        computer_id: deviceId, observation_surface: 'express', event_source: 'heartbeat', include_screenshot: false
      } }, 'Bearer ' + issued.token),
      { ...env, COPILOT_MCP_GUARDED_OBSERVE_ENABLED: 'false' },
      async () => { throw new Error('OAuth must not be used'); }
    );
    assert.equal(disabledCall.status, 403);
    const observed = await call('mel_observe', {
      computer_id: deviceId, observation_surface: 'express', event_source: 'heartbeat', include_screenshot: false
    });
    assert.equal(observed.status, 200);
    const result = JSON.parse((await observed.json()).result.content[0].text);
    assert.equal(result.event_history.events[0].kind, 'foreground');
    assert.equal(JSON.stringify(result).includes('must-not-be-returned'), false);
    assert.deepEqual(result.snapshot, {});
    const wrongDevice = await call('mel_observe', {
      computer_id: 'other-windows-pc', observation_surface: 'express', event_source: 'heartbeat', include_screenshot: false
    });
    assert.equal((await wrongDevice.json()).result.isError, true);
    const pinnedSha = globalThis.MEL_DEPLOYED_GIT_SHA;
    globalThis.MEL_DEPLOYED_GIT_SHA = 'c'.repeat(40);
    const staleSha = await call('mel_observe', {
      computer_id: deviceId, observation_surface: 'express', event_source: 'heartbeat', include_screenshot: false
    });
    assert.equal((await staleSha.json()).result.isError, true);
    globalThis.MEL_DEPLOYED_GIT_SHA = pinnedSha;
    await DB.prepare('UPDATE computer_devices SET halted=1 WHERE id=?').bind(deviceId).run();
    const stopped = await call('mel_observe', {
      computer_id: deviceId, observation_surface: 'express', event_source: 'heartbeat', include_screenshot: false
    });
    assert.equal((await stopped.json()).result.isError, true);
    await DB.prepare('UPDATE computer_devices SET halted=0 WHERE id=?').bind(deviceId).run();
    const revokedCredentialGrant = await maybeHandlePermissionBroker(new Request(
      `https://mel.example/api/permissions/v1/grants/${credentialGrant.id}/revoke`,
      { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: '{}' }
    ), env);
    assert.equal(revokedCredentialGrant.status, 200);
    const afterCredentialRevoke = await call('mel_observe', {
      computer_id: deviceId, observation_surface: 'express', event_source: 'heartbeat', include_screenshot: false
    });
    assert.equal((await afterCredentialRevoke.json()).result.isError, true);
    const screenshotAttempt = await call('mel_observe', {
      computer_id: deviceId, observation_surface: 'desktop', include_screenshot: true
    });
    assert.equal(screenshotAttempt.status, 400);
    for (const name of ['mel_act', 'mel_await', 'mel_halt']) {
      const denied = await call(name, { computer_id: deviceId });
      assert.equal(denied.status, 403, name);
    }
    const revoked = await maybeHandlePermissionBroker(new Request(
      `https://mel.example/api/permissions/v1/grants/${observeGrant.id}/revoke`,
      { method: 'POST', headers: { authorization, 'content-type': 'application/json' }, body: '{}' }
    ), env);
    assert.equal(revoked.status, 200);
    const afterRevoke = await call('mel_observe', {
      computer_id: deviceId, observation_surface: 'express', event_source: 'heartbeat', include_screenshot: false
    });
    const afterRevokeBody = (await afterRevoke.json()).result;
    assert.equal(afterRevokeBody.isError, true);
    assert.match(afterRevokeBody.content[0].text, /COPILOT_OBSERVE_NOT_AUTHORIZED/);
    assert.ok(credentialGrant.id);
  } finally {
    if (previousSha === undefined) delete globalThis.MEL_DEPLOYED_GIT_SHA;
    else globalThis.MEL_DEPLOYED_GIT_SHA = previousSha;
    DB.close();
  }
});
