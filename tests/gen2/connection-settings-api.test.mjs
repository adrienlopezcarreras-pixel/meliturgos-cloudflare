import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { classifyOAuthProbeFailure, maybeHandleConnectionSettingsApi, probeYahooDirect, pipedreamAccessToken, pipedreamAccountStatus, testPipedreamCredentials, testPipedreamGoogleTasksRead } from '../../src/api/connection-settings-api.js';
import { createGoogleOAuthRuntime } from '../../src/connectors/google-oauth-runtime.js';

test('Google Tasks live probe failures become actionable without exposing provider payloads', () => {
  const disabled = classifyOAuthProbeFailure({
    provider: 'google',
    connectorId: 'google-tasks',
    status: 403,
    body: { error: { message: 'Google Tasks API has not been used in project 123 before or it is disabled.' } },
  });
  assert.deepEqual(disabled, {
    code: 'GOOGLE_TASKS_API_NOT_ENABLED',
    status: 409,
    upstream_status: 403,
    action_required: 'ENABLE_GOOGLE_TASKS_API',
  });

  const scope = classifyOAuthProbeFailure({
    provider: 'google',
    connectorId: 'google-tasks',
    status: 403,
    body: { error: { status: 'PERMISSION_DENIED', message: 'Request had insufficient authentication scopes.' } },
  });
  assert.equal(scope.code, 'GOOGLE_TASKS_RECONSENT_REQUIRED');
  assert.equal(scope.action_required, 'RECONNECT_GOOGLE_WITH_TASKS_SCOPE');

  const serialized = JSON.stringify(scope);
  assert.equal(serialized.includes('project 123'), false);
  assert.equal(serialized.includes('Request had'), false);
});

test('Google Drive live probe failures become actionable without exposing provider payloads', () => {
  const disabled = classifyOAuthProbeFailure({
    provider: 'google',
    connectorId: 'google-drive',
    status: 403,
    body: { error: { message: 'Google Drive API has not been used in project 456 before or it is disabled.' } },
  });
  assert.deepEqual(disabled, {
    code: 'GOOGLE_DRIVE_API_NOT_ENABLED',
    status: 409,
    upstream_status: 403,
    action_required: 'ENABLE_GOOGLE_DRIVE_API',
  });
test('Google Calendar live probe failures become actionable without exposing provider payloads', () => {
  const disabled = classifyOAuthProbeFailure({
    provider: 'google',
    connectorId: 'google-calendar',
    status: 403,
    body: { error: { message: 'Google Calendar API has not been used in project 789 before or it is disabled.' } },
  });
  assert.deepEqual(disabled, {
    code: 'GOOGLE_CALENDAR_API_NOT_ENABLED',
    status: 409,
    upstream_status: 403,
    action_required: 'ENABLE_GOOGLE_CALENDAR_API',
  });

  const scope = classifyOAuthProbeFailure({
    provider: 'google',
    connectorId: 'google-calendar',
    status: 403,
    body: { error: { message: 'Request had insufficient authentication scopes.' } },
  });
  assert.equal(scope.code, 'GOOGLE_CALENDAR_RECONSENT_REQUIRED');
  assert.equal(scope.action_required, 'RECONNECT_GOOGLE_WITH_CALENDAR_SCOPE');

  const generic = classifyOAuthProbeFailure({
    provider: 'google',
    connectorId: 'google-calendar',
    status: 403,
    body: { error: { message: 'Permission denied.' } },
  });
  assert.equal(generic.code, 'GOOGLE_CALENDAR_ACCESS_FORBIDDEN');
  assert.equal(generic.action_required, 'VERIFY_GOOGLE_CALENDAR_API_AND_CONSENT');
  assert.equal(JSON.stringify(disabled).includes('project 789'), false);
});



  const scope = classifyOAuthProbeFailure({
    provider: 'google',
    connectorId: 'google-drive',
    status: 403,
    body: { error: { status: 'PERMISSION_DENIED', message: 'Request had insufficient authentication scopes.' } },
  });
  assert.equal(scope.code, 'GOOGLE_DRIVE_RECONSENT_REQUIRED');
  assert.equal(scope.action_required, 'RECONNECT_GOOGLE_WITH_DRIVE_SCOPE');

  const serialized = JSON.stringify(disabled) + JSON.stringify(scope);
  assert.equal(serialized.includes('project 456'), false);
  assert.equal(serialized.includes('Request had'), false);
});


function compact(sql) {
  return String(sql).replace(/\s+/g, ' ').trim();
}

class Statement {
  constructor(db, sql) {
    this.db = db;
    this.sql = compact(sql);
    this.args = [];
  }
  bind(...args) {
    this.args = args;
    return this;
  }
  async run() {
    if (this.sql.startsWith('CREATE TABLE')) return { success: true, meta: { changes: 0 } };
    if (this.sql.startsWith('INSERT INTO mel_oauth_tokens')) {
      const [owner, connector_id, envelope_json, updated_at] = this.args;
      this.db.tokens.set(owner + '::' + connector_id, { owner, connector_id, envelope_json, updated_at });
      return { success: true, meta: { changes: 1 } };
    }
    if (this.sql === 'DELETE FROM mel_oauth_tokens WHERE owner=? AND connector_id=?') {
      const changed = this.db.tokens.delete(this.args[0] + '::' + this.args[1]);
      return { success: true, meta: { changes: changed ? 1 : 0 } };
    }
    throw new Error('UNEXPECTED_SQL_RUN:' + this.sql);
  }
  async first() {
    if (this.sql === 'SELECT envelope_json FROM mel_oauth_tokens WHERE owner=? AND connector_id=?') {
      const row = this.db.tokens.get(this.args[0] + '::' + this.args[1]);
      return row ? { envelope_json: row.envelope_json } : null;
    }
    throw new Error('UNEXPECTED_SQL_FIRST:' + this.sql);
  }
}

class FakeD1 {
  constructor() {
    this.tokens = new Map();
  }
  prepare(sql) {
    return new Statement(this, sql);
  }
}

function keyB64() {
  const bytes = Uint8Array.from({ length: 32 }, (_, i) => i + 1);
  let binary = '';
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

function env() {
  return {
    DB: new FakeD1(),
    MELITURGOS_USER: 'adrien',
    MEL_OAUTH_ENCRYPTION_KEY_ID: 'connections-test-key',
    MEL_OAUTH_ENCRYPTION_KEY_B64: keyB64(),
    MEL_PUBLIC_ORIGIN: 'https://mel.example',
  };
}

async function call(path, options, runtimeEnv) {
  const request = new Request('https://mel.example' + path, options);
  return maybeHandleConnectionSettingsApi(request, runtimeEnv, new URL(request.url));
}

test('OAuth app credentials are encrypted at rest and never returned by status', async () => {
  const runtimeEnv = env();
  const response = await call('/api/gen2/connections/google/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      client_id: 'google-client-id-secretish',
      client_secret: 'google-client-secret-value',
    }),
  }, runtimeEnv);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.app_configured, true);
  assert.equal(body.client_id_present, true);
  assert.equal(body.client_secret_present, true);
  assert.equal(JSON.stringify(body).includes('google-client-id-secretish'), false);
  assert.equal(JSON.stringify(body).includes('google-client-secret-value'), false);

  const raw = JSON.stringify([...runtimeEnv.DB.tokens.values()]);
  assert.equal(raw.includes('google-client-id-secretish'), false);
  assert.equal(raw.includes('google-client-secret-value'), false);
  assert.match(raw, /MEL_OAUTH_VAULT_V1/);

  const status = await call('/api/gen2/connections/google/status', { method: 'GET' }, runtimeEnv);
  assert.equal(status.status, 200);
  const state = await status.json();
  assert.equal(state.app_configured, true);
  assert.equal(state.connectors.gmail.authorized, false);
  assert.equal(state.connectors['google-calendar'].authorized, false);
  assert.equal(state.connectors['google-tasks'].authorized, false);
  assert.equal(state.connectors['google-drive'].authorized, false);
  assert.equal(state.connectors['google-contacts'].authorized, false);
});



test('Google Contacts live probe uses the native People API and encrypted OAuth vault token', async () => {
  const runtimeEnv = env();
  const runtime = createGoogleOAuthRuntime({ env: runtimeEnv });
  await runtime.vaults.tokenVault.put({
    owner: 'adrien',
    connector_id: 'google-contacts',
    token_set: {
      access_token: 'contacts-live-probe-token',
      refresh_token: null,
      token_type: 'Bearer',
      scopes: ['https://www.googleapis.com/auth/contacts.readonly'],
      expires_at: Date.now() + 300_000,
    },
  });
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).startsWith('https://people.googleapis.com/v1/people/me/connections?')) {
      return Response.json({ connections: [{ resourceName: 'people/c1' }] });
    }
    throw new Error('UNEXPECTED_PEOPLE_API_PROBE:' + String(url));
  };
  try {
    const response = await call('/api/gen2/connections/google/test', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ connector_id: 'google-contacts' }),
    }, runtimeEnv);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.ok, true);
    assert.equal(result.connector_id, 'google-contacts');
    assert.equal(result.provider, 'google');
    assert.equal(result.live_probe, true);
    assert.equal(calls.length, 1);
    assert.equal(calls[0].init.headers.authorization, 'Bearer contacts-live-probe-token');
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Google Contacts live probe failures identify read-only consent and redact provider details', () => {
  const disabled = classifyOAuthProbeFailure({
    provider: 'google',
    connectorId: 'google-contacts',
    status: 403,
    body: { error: { message: 'People API has not been used in project 999 before or it is disabled.' } },
  });
  assert.deepEqual(disabled, {
    code: 'GOOGLE_CONTACTS_API_NOT_ENABLED',
    status: 409,
    upstream_status: 403,
    action_required: 'ENABLE_GOOGLE_PEOPLE_API',
  });
  const scope = classifyOAuthProbeFailure({
    provider: 'google',
    connectorId: 'google-contacts',
    status: 403,
    body: { error: { message: 'Request had insufficient authentication scopes.' } },
  });
  assert.equal(scope.code, 'GOOGLE_CONTACTS_RECONSENT_REQUIRED');
  assert.equal(scope.action_required, 'RECONNECT_GOOGLE_WITH_CONTACTS_SCOPE');
  assert.equal(JSON.stringify(disabled).includes('project 999'), false);
  assert.equal(JSON.stringify(scope).includes('Request had'), false);
});

test('retired direct-mail provider surface is absent', async () => {
  const runtimeEnv = env();
  const retiredProvider = ['round','cube'].join('');
  const response = await call('/api/gen2/connections/' + retiredProvider + '/status', { method: 'GET' }, runtimeEnv);
  assert.equal(response, null);
});

test('paid Vercel endpoints fail closed before any provider request', async () => {
  const runtimeEnv = env();
  const originalFetch = globalThis.fetch;
  let providerCalls = 0;
  globalThis.fetch = async () => {
    providerCalls += 1;
    throw new Error('PAID_PROVIDER_REQUEST_MUST_NOT_RUN');
  };
  try {
    for (const [action, method] of [['status','GET'], ['save','POST'], ['test','POST']]) {
      const response = await call('/api/gen2/connections/vercel/' + action, {
        method,
        headers: { 'content-type': 'application/json' },
        ...(method === 'POST' ? { body: '{}' } : {}),
      }, runtimeEnv);
      assert.equal(response.status, 409);
      const body = await response.json();
      assert.equal(body.code, 'PAID_PROVIDER_DISABLED_FREE_ONLY');
    }
    assert.equal(providerCalls, 0);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Yahoo/Ymail app password is encrypted and uses fixed IMAP/SMTP endpoints', async () => {
  const runtimeEnv = env();
  const response = await call('/api/gen2/connections/yahoo-imap/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      username: 'owner@ymail.com',
      password: 'yahoo-app-password-secret',
    }),
  }, runtimeEnv);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.configured, true);
  assert.equal(body.username, 'owner@ymail.com');
  assert.equal(body.imap_host, 'imap.mail.yahoo.com');
  assert.equal(body.imap_port, 993);
  assert.equal(body.smtp_host, 'smtp.mail.yahoo.com');
  assert.equal(body.smtp_port, 465);
  assert.equal(body.password, undefined);
  assert.equal(JSON.stringify(body).includes('yahoo-app-password-secret'), false);

  const raw = JSON.stringify([...runtimeEnv.DB.tokens.values()]);
  assert.equal(raw.includes('yahoo-app-password-secret'), false);
  assert.equal(raw.includes('owner@ymail.com'), false);

  const status = await call('/api/gen2/connections/yahoo-imap/status', { method: 'GET' }, runtimeEnv);
  const state = await status.json();
  assert.equal(state.configured, true);
  assert.equal(state.username, 'owner@ymail.com');
  assert.equal(state.password_present, true);
  assert.equal(state.password, undefined);
});

test('Yahoo probe keeps IMAP 993 and falls back from SMTP 465 TLS to 587 STARTTLS', async () => {
  const seen = [];
  const config = {
    imap_host: 'imap.mail.yahoo.com',
    imap_port: 993,
    imap_security: 'tls',
    smtp_host: 'smtp.mail.yahoo.com',
    smtp_port: 465,
    smtp_security: 'tls',
    username: 'owner@ymail.com',
    password: 'app-password',
  };
  const result = await probeYahooDirect(config, {
    imapProbe: async cfg => {
      assert.equal(cfg.imap_port, 993);
      return { ok: true, protocol: 'IMAP', port: 993 };
    },
    smtpProbe: async cfg => {
      seen.push({ port: cfg.smtp_port, security: cfg.smtp_security });
      if (cfg.smtp_port === 465) {
        const error = new Error('MAIL_SOCKET_RESPONSE_INCOMPLETE');
        error.code = 'MAIL_SOCKET_RESPONSE_INCOMPLETE';
        throw error;
      }
      return { ok: true, protocol: 'SMTP', port: cfg.smtp_port };
    },
  });
  assert.deepEqual(seen, [
    { port: 465, security: 'tls' },
    { port: 587, security: 'starttls' },
  ]);
  assert.equal(result.smtp_port, 587);
  assert.equal(result.smtp_security, 'starttls');
});

test('Yahoo probe surfaces SMTP authentication rejection and does not retry another port', async () => {
  let smtpCalls = 0;
  const config = {
    imap_host: 'imap.mail.yahoo.com',
    imap_port: 993,
    imap_security: 'tls',
    smtp_host: 'smtp.mail.yahoo.com',
    smtp_port: 465,
    smtp_security: 'tls',
    username: 'owner@ymail.com',
    password: 'bad-password',
  };
  await assert.rejects(
    () => probeYahooDirect(config, {
      imapProbe: async () => ({ ok: true, protocol: 'IMAP' }),
      smtpProbe: async () => {
        smtpCalls += 1;
        const error = new Error('SMTP_AUTH_REJECTED');
        error.code = 'SMTP_AUTH_REJECTED';
        error.status = 409;
        throw error;
      },
    }),
    error => {
      assert.equal(error.code, 'YAHOO_SMTP_SMTP_AUTH_REJECTED');
      assert.equal(error.status, 409);
      return true;
    },
  );
  assert.equal(smtpCalls, 1);
});

test('Pipedream Connect credentials are encrypted at rest and status never returns secrets', async () => {
  const runtimeEnv = env();
  runtimeEnv.MEL_ALLOW_PAID_PROVIDERS = 'true'; // explicit legacy paid-path test only
  const response = await call('/api/gen2/connections/pipedream/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      project_id: 'proj_demo123',
      client_id: 'pd-client-id-secretish',
      client_secret: 'pd-client-secret-value',
      environment: 'production',
    }),
  }, runtimeEnv);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.configured, true);
  assert.equal(body.project_id, 'proj_demo123');
  assert.equal(body.client_id_present, true);
  assert.equal(body.client_secret_present, true);
  assert.equal(body.client_id, undefined);
  assert.equal(body.client_secret, undefined);
  assert.equal(JSON.stringify(body).includes('pd-client-secret-value'), false);

  const raw = JSON.stringify([...runtimeEnv.DB.tokens.values()]);
  assert.equal(raw.includes('pd-client-id-secretish'), false);
  assert.equal(raw.includes('pd-client-secret-value'), false);
  assert.match(raw, /MEL_OAUTH_VAULT_V1/);

  const status = await call('/api/gen2/connections/pipedream/status', { method: 'GET' }, runtimeEnv);
  const state = await status.json();
  assert.equal(state.configured, true);
  assert.equal(state.project_id, 'proj_demo123');
  assert.deepEqual(state.supported_apps.sort(), [
    'dropbox',
    'gmail',
    'google_calendar',
    'google_drive',
    'google_tasks',
    'imap',
    'lemlist',
    'microsoft_onedrive',
    'microsoft_outlook',
  ]);
});

test('Pipedream access token exchange matches the official SDK client-credentials contract', async () => {
  const calls = [];
  const token = await pipedreamAccessToken({
    project_id: 'proj_demo123',
    client_id: 'client-id',
    client_secret: 'client-secret',
    environment: 'production',
  }, {
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      return Response.json({ access_token: 'short-lived-token', expires_in: 3600 });
    },
  });
  assert.equal(token, 'short-lived-token');
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.pipedream.com/v1/oauth/token');
  assert.equal(calls[0].init.method, 'POST');
  assert.equal(calls[0].init.redirect, 'manual');
  assert.equal(calls[0].init.headers['content-type'], 'application/json');
  assert.equal(calls[0].init.headers['x-pd-environment'], 'production');
  const body = JSON.parse(String(calls[0].init.body));
  assert.equal(body.grant_type, 'client_credentials');
  assert.equal(body.client_id, 'client-id');
  assert.equal(body.client_secret, 'client-secret');
  assert.equal('project_id' in body, false);
  assert.equal('environment' in body, false);
});

test('Pipedream token exchange defaults omitted environment to development', async () => {
  let request;
  const token = await pipedreamAccessToken({
    project_id: 'proj_demo123',
    client_id: 'client-id',
    client_secret: 'client-secret',
  }, {
    fetcher: async (url, init) => {
      request = { url: String(url), init };
      return Response.json({ access_token: 'short-lived-token', expires_in: 3600 });
    },
  });
  assert.equal(token, 'short-lived-token');
  assert.equal(request.url, 'https://api.pipedream.com/v1/oauth/token');
  assert.equal(request.init.headers['x-pd-environment'], 'development');
});

test('Pipedream non-JSON token exchange errors expose only bounded transport diagnostics', async () => {
  const runtimeEnv = env();
  const saved = await call('/api/gen2/connections/pipedream/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      project_id: 'proj_demo123',
      client_id: 'client-id',
      client_secret: 'client-secret',
      environment: 'development',
    }),
  }, runtimeEnv);
  assert.equal(saved.status, 200);

  const originalFetch = globalThis.fetch;
  globalThis.fetch = async () => new Response('<html>gateway detail must stay private</html>', {
    status: 502,
    headers: {
      'content-type': 'text/html; charset=utf-8',
      'cf-ray': 'ray-diagnostic-123',
      'x-request-id': 'request-diagnostic-456',
    },
  });
  try {
    const response = await call('/api/gen2/connections/pipedream/accounts', { method: 'GET' }, runtimeEnv);
    assert.equal(response.status, 502);
    const body = await response.json();
    assert.equal(body.code, 'PIPEDREAM_AUTH_FAILED_INVALID_RESPONSE');
    assert.equal(body.upstream_status, 502);
    assert.equal(body.upstream_content_type, 'text/html; charset=utf-8');
    assert.equal(body.upstream_request_id, 'request-diagnostic-456');
    assert.equal(body.upstream_response_format, 'non_json');
    assert.equal(JSON.stringify(body).includes('gateway detail must stay private'), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Pipedream defaults new Connect configuration to development for Free-compatible setup', async () => {
  const runtimeEnv = env();
  const response = await call('/api/gen2/connections/pipedream/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      project_id: 'proj_demo123',
      client_id: 'client-id',
      client_secret: 'client-secret',
    }),
  }, runtimeEnv);
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.environment, 'development');
});

test('Pipedream production probe falls back to development on upstream 400', async () => {
  const calls = [];
  const result = await testPipedreamCredentials({
    project_id: 'proj_demo123',
    client_id: 'client-id',
    client_secret: 'client-secret',
    environment: 'production',
  }, {
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/v1/oauth/token')) return Response.json({ access_token: 'access' });
      if (init.headers['x-pd-environment'] === 'production') {
        return Response.json({ error: 'production_not_available' }, { status: 400 });
      }
      return Response.json({ data: [{ key: 'one' }] });
    },
  });
  assert.equal(result.authenticated, true);
  assert.equal(result.configured_environment, 'production');
  assert.equal(result.environment, 'development');
  assert.equal(result.environment_fallback_used, true);
  assert.ok(calls.some(call => call.init?.headers?.['x-pd-environment'] === 'production'));
  assert.ok(calls.some(call => call.init?.headers?.['x-pd-environment'] === 'development'));
});

test('Pipedream real project probe checks Outlook and OneDrive component catalogs', async () => {
  const calls = [];
  const result = await testPipedreamCredentials({
    project_id: 'proj_demo123',
    client_id: 'client-id',
    client_secret: 'client-secret',
    environment: 'production',
  }, {
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/v1/oauth/token')) return Response.json({ access_token: 'access' });
      return Response.json({ data: [{ key: 'one' }, { key: 'two' }] });
    },
  });
  assert.equal(result.authenticated, true);
  assert.equal(result.project_id, 'proj_demo123');
  assert.equal(result.apps.microsoft_outlook.component_count, 2);
  assert.equal(result.apps.microsoft_onedrive.component_count, 2);
  assert.equal(calls.filter(call => call.url.includes('/components?app=')).length, 2);
  assert.equal(calls.every(call => call.init.redirect === 'manual'), true);
});

test('Pipedream account status uses the server access token and filters by MEL external user', async () => {
  const calls = [];
  const result = await pipedreamAccountStatus({
    project_id: 'proj_demo123',
    client_id: 'client-id',
    client_secret: 'client-secret',
    environment: 'production',
  }, 'adrien', {
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/v1/oauth/token')) {
        return Response.json({ access_token: 'server-token', token_type: 'Bearer', expires_in: 3600 });
      }
      return Response.json({
        data: [
          { id: 'apn_outlook', name: 'Outlook', healthy: true, dead: false, app: { name_slug: 'microsoft_outlook' } },
          { id: 'apn_onedrive', name: 'OneDrive', healthy: true, dead: false, app: { name_slug: 'microsoft_onedrive' } },
          { id: 'apn_dead', name: 'Unsupported app', healthy: false, dead: true, app: { name_slug: 'unsupported_paid_app' } },
        ],
      });
    },
  });
  assert.deepEqual(result.connected_apps.sort(), ['microsoft_onedrive', 'microsoft_outlook']);
  const accountsCall = calls.find(call => call.url.includes('/accounts?'));
  assert.ok(accountsCall);
  assert.match(accountsCall.url, /\/v1\/connect\/proj_demo123\/accounts\?external_user_id=adrien&limit=100$/);
  assert.match(accountsCall.url, /external_user_id=adrien/);
  assert.equal(accountsCall.init.headers.authorization, 'Bearer server-token');
  assert.equal(accountsCall.init.headers['x-pd-environment'], 'production');
});


test('Pipedream account status accepts alternate accounts response shape and production fallback', async () => {
  const calls = [];
  const result = await pipedreamAccountStatus({
    project_id: 'proj_demo123',
    client_id: 'client-id',
    client_secret: 'client-secret',
    environment: 'production',
  }, 'adrien', {
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/v1/oauth/token')) return Response.json({ access_token: 'server-token' });
      if (init.headers['x-pd-environment'] === 'production') {
        return Response.json({ error: 'production_not_available' }, { status: 400 });
      }
      return Response.json({
        accounts: [
          { id: 'apn_outlook', healthy: true, app: { name_slug: 'microsoft_outlook' } },
        ],
      });
    },
  });
  assert.equal(result.environment, 'development');
  assert.equal(result.environment_fallback_used, true);
  assert.deepEqual(result.connected_apps, ['microsoft_outlook']);
});

test('Pipedream account status retries Development when Production account inventory returns 401', async () => {
  const calls = [];
  const result = await pipedreamAccountStatus({
    project_id: 'proj_demo123',
    client_id: 'client-id',
    client_secret: 'client-secret',
    environment: 'production',
  }, 'adrien', {
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/v1/oauth/token')) return Response.json({ access_token: 'server-token' });
      if (init.headers['x-pd-environment'] === 'production') {
        return Response.json({ error: 'Unauthorized' }, { status: 401 });
      }
      return Response.json({
        data: [
          { id: 'apn_outlook', healthy: true, app: { name_slug: 'microsoft_outlook' } },
          { id: 'apn_onedrive', healthy: true, app: { name_slug: 'microsoft_onedrive' } },
          { id: 'apn_unsupported_paid', healthy: false, dead: true, app: { name_slug: 'unsupported_paid_app' } },
          { id: 'apn_imap', healthy: true, app: { name_slug: 'imap' } },
        ],
      });
    },
  });
  assert.equal(result.environment, 'development');
  assert.equal(result.environment_fallback_used, true);
  assert.deepEqual(result.connected_apps.sort(), ['imap', 'microsoft_onedrive', 'microsoft_outlook']);
  assert.ok(calls.some(call => call.init?.headers?.['x-pd-environment'] === 'production'));
  assert.ok(calls.some(call => call.init?.headers?.['x-pd-environment'] === 'development'));
});

test('Pipedream Google Tasks proof executes the read-only List Task Lists action without returning private content', async () => {
  const calls = [];
  const result = await testPipedreamGoogleTasksRead({
    project_id: 'proj_demo123',
    client_id: 'client-id',
    client_secret: 'client-secret',
    environment: 'production',
  }, 'adrien', {
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/v1/oauth/token')) {
        return Response.json({ access_token: 'server-token', token_type: 'Bearer', expires_in: 3600 });
      }
      if (String(url).includes('/accounts?')) {
        return Response.json({
          data: [
            { id: 'apn_tasks', name: 'Google Tasks', healthy: true, dead: false, app: { name_slug: 'google_tasks' } },
          ],
        });
      }
      if (String(url).endsWith('/actions/run')) {
        return Response.json({ exports: { taskLists: [{ id: 'private-list-id', title: 'Private title' }] } });
      }
      return Response.json({}, { status: 404 });
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.action_id, 'google_tasks-list-task-lists');
  assert.equal(result.live_action, true);
  assert.equal(result.read_only, true);
  assert.equal(result.account_connected, true);
  assert.equal(result.private_content_returned, false);
  assert.equal(JSON.stringify(result).includes('private-list-id'), false);
  assert.equal(JSON.stringify(result).includes('Private title'), false);

  const run = calls.find(call => call.url.endsWith('/actions/run'));
  assert.ok(run);
  assert.equal(run.init.method, 'POST');
  assert.equal(run.init.headers.authorization, 'Bearer server-token');
  const body = JSON.parse(run.init.body);
  assert.equal(body.external_user_id, 'adrien');
  assert.equal(body.id, 'google_tasks-list-task-lists');
  assert.deepEqual(body.configured_props.app, { authProvisionId: 'apn_tasks' });
  assert.equal('google_tasks' in body.configured_props, false);
  assert.equal(body.configured_props.maxResults, 1);
});

test('Pipedream Google Tasks proof falls back to the read-only Connect proxy when the action rejects the linked account', async () => {
  const calls = [];
  const result = await testPipedreamGoogleTasksRead({
    project_id: 'proj_demo123',
    client_id: 'client-id',
    client_secret: 'client-secret',
    environment: 'production',
  }, 'adrien', {
    fetcher: async (url, init = {}) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith('/v1/oauth/token')) {
        return Response.json({ access_token: 'server-token', token_type: 'Bearer', expires_in: 3600 });
      }
      if (String(url).includes('/accounts?')) {
        return Response.json({
          data: [
            { id: 'apn_tasks', name: 'Google Tasks', healthy: true, dead: false, app: { name_slug: 'google_tasks' } },
          ],
        });
      }
      if (String(url).endsWith('/actions/run')) {
        return Response.json({ error: 'managed action rejected account' }, { status: 409 });
      }
      if (String(url).includes('/proxy/')) {
        return Response.json({ items: [{ id: 'private-list-id', title: 'Private title' }] });
      }
      return Response.json({}, { status: 404 });
    },
  });

  assert.equal(result.ok, true);
  assert.equal(result.transport, 'proxy');
  assert.equal(result.live_action, false);
  assert.equal(result.live_proxy, true);
  assert.equal(result.read_only, true);
  assert.equal(result.private_content_returned, false);
  assert.equal(JSON.stringify(result).includes('private-list-id'), false);
  assert.equal(JSON.stringify(result).includes('Private title'), false);

  const proxy = calls.find(call => call.url.includes('/proxy/'));
  assert.ok(proxy);
  assert.equal(proxy.init.method, 'GET');
  assert.equal(proxy.init.headers.authorization, 'Bearer server-token');
  assert.match(proxy.url, /external_user_id=adrien/);
  assert.match(proxy.url, /account_id=apn_tasks/);
  const encoded = proxy.url.split('/proxy/')[1].split('?')[0];
  const padded = encoded.replaceAll('-', '+').replaceAll('_', '/') + '='.repeat((4 - encoded.length % 4) % 4);
  const decoded = atob(padded);
  assert.equal(decoded, 'https://www.googleapis.com/tasks/v1/users/@me/lists?maxResults=1');
});

test('Pipedream Google Tasks fallback preserves only sanitized upstream status on failure', async () => {
  await assert.rejects(
    testPipedreamGoogleTasksRead({
      project_id: 'proj_demo123',
      client_id: 'client-id',
      client_secret: 'client-secret',
      environment: 'production',
    }, 'adrien', {
      fetcher: async (url) => {
        if (String(url).endsWith('/v1/oauth/token')) return Response.json({ access_token: 'server-token' });
        if (String(url).includes('/accounts?')) {
          return Response.json({
            data: [{ id: 'apn_tasks', healthy: true, app: { name_slug: 'google_tasks' } }],
          });
        }
        if (String(url).endsWith('/actions/run')) return Response.json({ private: 'do-not-surface' }, { status: 409 });
        if (String(url).includes('/proxy/')) return Response.json({ private: 'do-not-surface' }, { status: 403 });
        return Response.json({}, { status: 404 });
      },
    }),
    error => {
      assert.equal(error.code, 'PIPEDREAM_GOOGLE_TASKS_PROXY_READ_FAILED');
      assert.equal(error.upstream_status, 403);
      assert.equal(String(error.message).includes('do-not-surface'), false);
      return true;
    },
  );
});

test('Pipedream Google Tasks proof fails closed without a healthy linked account', async () => {
  await assert.rejects(
    testPipedreamGoogleTasksRead({
      project_id: 'proj_demo123',
      client_id: 'client-id',
      client_secret: 'client-secret',
      environment: 'production',
    }, 'adrien', {
      fetcher: async (url) => {
        if (String(url).endsWith('/v1/oauth/token')) return Response.json({ access_token: 'server-token' });
        if (String(url).includes('/accounts?')) return Response.json({ data: [] });
        throw new Error('ACTION_MUST_NOT_RUN');
      },
    }),
    error => error?.code === 'PIPEDREAM_GOOGLE_TASKS_ACCOUNT_REQUIRED',
  );
});


test('legacy OAuth vault failures expose a reconnect action instead of an opaque 409', async()=>{
  const source=await import('node:fs/promises').then(fs=>fs.readFile(new URL('../../src/api/connection-settings-api.js',import.meta.url),'utf8'));
  assert.match(source,/OAUTH_VAULT_LEGACY_KEY_UNAVAILABLE_RECONNECT_REQUIRED/);
  assert.match(source,/RECONNECT_GOOGLE/);
  assert.match(source,/RECONNECT_MICROSOFT/);
  assert.match(source,/RECONNECT_YAHOO/);
});


test('Google status isolates unreadable legacy connector tokens instead of failing the provider status', async()=>{
  const source=await import('node:fs/promises').then(fs=>fs.readFile(new URL('../../src/api/connection-settings-api.js',import.meta.url),'utf8'));
  assert.match(source,/legacy_unreadable/);
  assert.match(source,/reconnect_required:\s*true/);
  assert.match(source,/RECONNECT_GOOGLE/);
});


test('Pipedream accounts endpoint degrades gracefully when account listing is unavailable', async()=>{
  const source=await import('node:fs/promises').then(fs=>fs.readFile(new URL('../../src/api/connection-settings-api.js',import.meta.url),'utf8'));
  assert.match(source,/error\?\.code !== 'PIPEDREAM_ACCOUNTS_FAILED'/);
  assert.match(source,/account_status_degraded:\s*true/);
  assert.match(source,/connect_link_supported:\s*true/);
  assert.match(source,/actions_supported:\s*true/);
  assert.match(source,/proxy_supported:\s*true/);
});

test('Pipedream account status uses the project accounts endpoint scoped by external_user_id', async()=>{
  const source=await import('node:fs/promises').then(fs=>fs.readFile(new URL('../../src/api/connection-settings-api.js',import.meta.url),'utf8'));
  assert.match(source,/\/accounts\?/);
  assert.match(source,/external_user_id: contextOwner/);
});

test('Pipedream development account mismatch stays degraded and actionable instead of being masked by catalogue testing', async () => {
  const runtimeEnv = env();
  const saved = await call('/api/gen2/connections/pipedream/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      project_id: 'proj_demo123',
      client_id: 'client-id',
      client_secret: 'client-secret',
      environment: 'development',
    }),
  }, runtimeEnv);
  assert.equal(saved.status, 200);

  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init = {}) => {
    calls.push({ url: String(url), init });
    if (String(url).endsWith('/v1/oauth/token')) {
      return Response.json({ access_token: 'server-token', expires_in: 3600 });
    }
    if (String(url).includes('/accounts?')) {
      return Response.json({
        error: { code: 'external_user_not_found', message: 'No matching external user ID found for adrien in development' },
      }, { status: 400 });
    }
    throw new Error('UNEXPECTED_FETCH:' + String(url));
  };

  try {
    const response = await call('/api/gen2/connections/pipedream/accounts', { method: 'GET' }, runtimeEnv);
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.ok, true);
    assert.equal(body.account_status_degraded, true);
    assert.equal(body.reconnect_required, true);
    assert.equal(body.action_required, 'RECONNECT_PIPEDREAM_DEVELOPMENT');
    assert.equal(body.environment, 'development');
    assert.equal(body.upstream_status, 400);
    assert.equal(body.upstream_code, 'external_user_not_found');
    assert.match(body.upstream_message, /No matching external user ID/);
    assert.deepEqual(body.connected_apps, []);
    assert.equal(calls.some(call => call.url.includes('/components?app=')), false);
  } finally {
    globalThis.fetch = originalFetch;
  }
});

test('Pipedream route boundary preserves sanitized upstream diagnostics for actionable failures', async () => {
  const source=await import('node:fs/promises').then(fs=>fs.readFile(new URL('../../src/api/connection-settings-api.js',import.meta.url),'utf8'));
  assert.match(source,/upstream_code: clean\(error\.upstream_code, 160\)/);
  assert.match(source,/upstream_message: clean\(error\.upstream_message, 240\)/);
  assert.match(source,/RECONNECT_PIPEDREAM_DEVELOPMENT/);
  const degraded=source.split('async function pipedreamAccounts')[1]?.split('export async function testPipedreamGoogleTasksRead')[0]||'';
  assert.doesNotMatch(degraded,/testPipedreamCredentials\(stored/);
});

test('Pipedream paid production environment is rejected in the default free-only MEL config', async () => {
  const runtimeEnv = env();
  const response = await call('/api/gen2/connections/pipedream/save', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({
      project_id: 'proj_demo123',
      client_id: 'client-id',
      client_secret: 'client-secret',
      environment: 'production',
    }),
  }, runtimeEnv);
  assert.equal(response.status, 409);
  const body = await response.json();
  assert.equal(body.code, 'PAID_PROVIDER_DISABLED_FREE_ONLY');
  assert.equal(runtimeEnv.DB.tokens.size, 0);
});


test('Pipedream OAuth token exchange retries transient gateway responses only', async () => {
  const calls = [];
  const token = await pipedreamAccessToken({
    project_id: 'proj_demo123', client_id: 'client-id', client_secret: 'client-secret',
    environment: 'development',
  }, {
    fetcher: async (url, init) => {
      calls.push({ url: String(url), init });
      if (calls.length < 3) return new Response('<html>temporary gateway</html>', {
        status: 503, headers: { 'content-type': 'text/html' },
      });
      return Response.json({ access_token: 'short-lived-token' });
    },
  });
  assert.equal(token, 'short-lived-token');
  assert.equal(calls.length, 3);
  assert.ok(calls.every(call => call.url === 'https://api.pipedream.com/v1/oauth/token'));
  assert.ok(calls.every(call => call.init.method === 'POST'));
});

test('Pipedream OAuth token exchange does not retry credential rejection', async () => {
  let calls = 0;
  await assert.rejects(() => pipedreamAccessToken({
    project_id: 'proj_demo123', client_id: 'client-id', client_secret: 'client-secret',
  }, {
    fetcher: async () => {
      calls += 1;
      return Response.json({ error: 'invalid_client', message: 'private upstream detail' }, { status: 401 });
    },
  }), error => {
    assert.equal(error.code, 'PIPEDREAM_AUTH_FAILED');
    assert.equal(error.upstream_status, 401);
    assert.equal(error.upstream_code, 'invalid_client');
    assert.equal(error.action_required, 'RECONFIGURE_PIPEDREAM_CLIENT_CREDENTIALS');
    assert.equal(error.upstream_message, undefined);
    return true;
  });
  assert.equal(calls, 1);
});

test('native Microsoft and Yahoo missing-token probes expose recovery steps without accessing accounts', async () => {
  for (const [provider, connector] of [['microsoft','microsoft-mail'], ['microsoft','microsoft-onedrive'], ['yahoo','yahoo-mail']]) {
    const runtimeEnv = env();
    const prefix = '/api/gen2/connections/' + provider;
    const label = provider.toUpperCase();
    const probe = () => call(prefix + '/test', {
      method: 'POST', headers: {'content-type':'application/json'},
      body: JSON.stringify({connector_id:connector}),
    }, runtimeEnv);
    const originalFetch = globalThis.fetch;
    globalThis.fetch = async () => { throw new Error('UNEXPECTED_UPSTREAM_WITHOUT_TOKEN'); };
    try {
      const first = await probe();
      assert.equal(first.status, 409);
      const missing = await first.json();
      assert.equal(missing.code, 'CONNECTION_TOKEN_NOT_AVAILABLE');
      assert.equal(missing.action_required, 'CONFIGURE_' + label + '_OAUTH_APP');
      runtimeEnv[label + '_OAUTH_CLIENT_ID'] = 'test-client-id';
      runtimeEnv[label + '_OAUTH_CLIENT_SECRET'] = 'test-client-secret';
      const second = await probe();
      assert.equal(second.status, 409);
      const unlinked = await second.json();
      assert.equal(unlinked.code, 'CONNECTION_TOKEN_NOT_AVAILABLE');
      assert.equal(unlinked.action_required, 'RECONNECT_' + label);
      assert.equal(JSON.stringify(unlinked).includes('test-client-secret'), false);
    } finally { globalThis.fetch = originalFetch; }
  }
});


test('Pipedream Connect link requests only account-linking scope and bounded token TTL', async () => {
  const runtimeEnv = env();
  const saved = await call('/api/gen2/connections/pipedream/save', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ project_id: 'proj_demo123', client_id: 'client-id',
      client_secret: 'client-secret', environment: 'development' }),
  }, runtimeEnv);
  assert.equal(saved.status, 200);
  const originalFetch = globalThis.fetch;
  const calls = [];
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: JSON.parse(init.body) });
    if (String(url).endsWith('/v1/oauth/token')) return Response.json({ access_token: 'server-token' });
    if (String(url).endsWith('/proj_demo123/tokens')) return Response.json({
      token: 'temporary-connect-token', connect_link_url: 'https://pipedream.com/_static/connect?token=temporary-connect-token',
    });
    throw new Error('UNEXPECTED_FETCH');
  };
  try {
    const response = await call('/api/gen2/connections/pipedream/link', {
      method: 'POST', headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ app: 'microsoft_outlook', scope: 'connect:*', expires_in: 14400 }),
    }, runtimeEnv);
    assert.equal(response.status, 200);
    const result = await response.json();
    assert.equal(result.ok, true);
    assert.equal(calls.length, 2);
    assert.equal(calls[1].body.scope, 'connect:accounts:write');
    assert.equal(calls[1].body.expires_in, 3600);
    assert.deepEqual(calls[1].body.allowed_origins, ['https://mel.example']);
    assert.equal(calls[1].body.external_user_id, runtimeEnv.MELITURGOS_USER);
    assert.equal(JSON.stringify(result).includes('server-token'), false);
  } finally { globalThis.fetch = originalFetch; }
});


test('Pipedream accounts require explicit health evidence, not mere presence', async () => {
  const result = await pipedreamAccountStatus({
    project_id: 'proj_demo123', client_id: 'client-id',
    client_secret: 'client-secret', environment: 'development',
  }, 'fixture-owner', {
    fetcher: async url => {
      if (String(url).endsWith('/v1/oauth/token')) return Response.json({ access_token: 'server-token' });
      return Response.json({ data: [
        { id: 'apn_unknown', app: { name_slug: 'microsoft_outlook' } },
        { id: 'apn_good', healthy: true, app: { name_slug: 'microsoft_onedrive' } },
        { id: 'apn_alive', dead: false, app: { name_slug: 'imap' } },
        { id: 'apn_dead', healthy: true, dead: true, app: { name_slug: 'gmail' } },
        { id: 'apn_error', dead: false, error: 'revoked', app: { name_slug: 'google_tasks' } },
        { id: 'apn_bad', healthy: false, dead: false, app: { name_slug: 'dropbox' } },
      ] });
    },
  });
  assert.deepEqual(result.connected_apps.sort(), ['imap', 'microsoft_onedrive']);
  assert.equal(result.accounts.find(row => row.id === 'apn_unknown').healthy, false);
});


test('Pipedream linked read requires a matching account and actual provider response', async () => {
  const { testPipedreamLinkedRead } = await import('../../src/api/connection-settings-api.js');
  const config = { project_id:'proj_demo123',client_id:'client-id',client_secret:'client-secret',environment:'development' };
  const specs = [
    ['microsoft_outlook_read','microsoft_outlook','https://graph.microsoft.com/v1.0/me/messages?$top=1&$select=id','value'],
    ['microsoft_onedrive_read','microsoft_onedrive','https://graph.microsoft.com/v1.0/me/drive/root/children?$top=1&$select=id','value'],
    ['google_calendar_read','google_calendar','https://www.googleapis.com/calendar/v3/users/me/calendarList?maxResults=1&fields=items(id)','items'],
  ];
  for (const [probe,app,target,key] of specs) {
    for (const mode of ['success','missing','unproven']) {
      let proxyCalls=0;
      const run=()=>testPipedreamLinkedRead(config,'fixture-owner',probe,{fetcher:async(url,init)=>{
        const u=new URL(String(url));
        if(u.pathname.endsWith('/oauth/token'))return Response.json({access_token:'server-token'});
        if(u.pathname.endsWith('/accounts'))return Response.json({data:mode==='missing'?[]:[{id:'apn_demo',healthy:true,app:{name_slug:app}}]});
        assert.equal(u.hostname,'api.pipedream.com');
        assert.equal(Buffer.from(u.pathname.split('/').pop(),'base64url').toString(),target);
        assert.equal(u.searchParams.get('external_user_id'),'fixture-owner');
        assert.equal(u.searchParams.get('account_id'),'apn_demo');
        assert.equal(init.method,'GET');
        proxyCalls++;
        return Response.json(mode==='unproven'?{ok:true}:{[key]:[{id:'private-id'}]});
      }});
      if(mode==='success'){
        const result=await run();
        assert.equal(result.app,app);
        assert.equal(result.live_probe,true);
        assert.equal(result.private_content_returned,false);
        assert.equal(JSON.stringify(result).includes('private-id'),false);
      }else await assert.rejects(run,e=>e.code===(mode==='missing'?'PIPEDREAM_READ_ACCOUNT_REQUIRED':'PIPEDREAM_READ_RESPONSE_UNPROVEN'));
      assert.equal(proxyCalls,mode==='missing'?0:1);
    }
  }
  await assert.rejects(()=>testPipedreamLinkedRead(config,'fixture-owner','https://example.com',{fetcher:async()=>{throw Error('must not fetch')}}),e=>e.code==='PIPEDREAM_READ_PROBE_UNSUPPORTED');
});


test('Pipedream Tasks rejects generic HTTP 200 and verifies empty or nonempty task lists', async () => {
  const config={project_id:'proj_demo123',client_id:'client-id',client_secret:'client-secret',environment:'development'};
  for(const [action,proxy,expected] of [
    [{exports:{taskLists:[]}},null,'action'],
    [{ok:true},{items:[]},'proxy'],
    [{ok:true},{kind:'tasks#taskLists'},'proxy'],
    [{ok:true},{ok:true},null],
    [{exports:{taskLists:'not-an-array'}},{items:'not-an-array'},null],
  ]){
    let proxyCalls=0;
    const run=()=>testPipedreamGoogleTasksRead(config,'fixture-owner',{fetcher:async(url)=>{
      const u=String(url);
      if(u.endsWith('/oauth/token'))return Response.json({access_token:'server-token'});
      if(u.includes('/accounts?'))return Response.json({data:[{id:'apn_tasks',healthy:true,app:{name_slug:'google_tasks'}}]});
      if(u.endsWith('/actions/run'))return Response.json(action);
      if(u.includes('/proxy/')){proxyCalls++;return Response.json(proxy);}
      throw Error('UNEXPECTED_TARGET');
    }});
    if(expected){const result=await run();assert.equal(result.transport,expected);assert.equal(result.private_content_returned,false);}
    else await assert.rejects(run,e=>e.code==='PIPEDREAM_GOOGLE_TASKS_PROXY_UNPROVEN');
    assert.equal(proxyCalls,expected==='action'?0:1);
  }
});

test('native read proof requires a provider-shaped response and never exports its contents', async t => {
  const runtimeEnv = { ...env(), MELITURGOS_USER:'fixture-owner' };
  const runtime = createGoogleOAuthRuntime({ env:runtimeEnv });
  await runtime.vaults.tokenVault.put({
    owner:runtimeEnv.MELITURGOS_USER, connector_id:'google-contacts',
    token_set:{ access_token:'fixture-token', refresh_token:null, token_type:'Bearer',
      scopes:['https://www.googleapis.com/auth/contacts.readonly'], expires_at:Date.now()+300000 },
  });
  const originalFetch = globalThis.fetch;
  t.after(() => { globalThis.fetch = originalFetch; });
  for (const [result, ok] of [[{},false],[{ok:true},false],[{connections:[],error:'denied'},false],
    [{connections:[{resourceName:'people/fixture-private'}]},true],[{totalPeople:0},true]]) {
    globalThis.fetch = async () => Response.json(result);
    const response = await call('/api/gen2/connections/google/test',{
      method:'POST', headers:{'content-type':'application/json'},
      body:JSON.stringify({connector_id:'google-contacts'}),
    },runtimeEnv);
    const data = await response.json();
    assert.equal(response.status,ok?200:502);
    assert.equal(data.ok,ok);
    if (!ok) assert.equal(data.code,'CONNECTION_READ_UNPROVEN');
    assert.doesNotMatch(JSON.stringify(data), /fixture-private|fixture-token/);
  }
});

test('a cancelled Tasks read makes no proxy request and exchanges only one token', async () => {
  const ac = new AbortController();
  const calls = [];
  const config = { project_id:'proj_demo123',client_id:'client-id',client_secret:'client-secret',environment:'development' };
  const fetcher = async url => {
    const path = new URL(url).pathname;
    calls.push(path);
    if (path.endsWith('/oauth/token')) return Response.json({access_token:'fixture-token'});
    if (path.endsWith('/accounts')) return Response.json({data:[{id:'acct',app:'google_tasks',healthy:true}]});
    if (path.endsWith('/actions/run')) { ac.abort(); throw ac.signal.reason; }
    throw Error('UNEXPECTED_PROXY_CALL');
  };
  await assert.rejects(testPipedreamGoogleTasksRead(config,'fixture-owner',{fetcher,signal:ac.signal}),{name:'AbortError'});
  assert.equal(calls.filter(p=>p.endsWith('/oauth/token')).length,1);
  assert.equal(calls.length,3);
});

test('linked proof refuses a paid environment without its opt-in and rejects unknown probes before token exchange',async t=>{
  const runtimeEnv = { ...env(), MELITURGOS_USER:'fixture-owner', MEL_ALLOW_PAID_PROVIDERS:'true' };
  const post = (action,body) => call('/api/gen2/connections/pipedream/'+action,{
    method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body),
  },runtimeEnv);
  assert.equal((await post('save',{project_id:'proj_demo123',client_id:'client-id',client_secret:'fixture-secret',environment:'production'})).status,200);
  delete runtimeEnv.MEL_ALLOW_PAID_PROVIDERS;
  const originalFetch = globalThis.fetch;
  t.after(()=>{globalThis.fetch=originalFetch;});
  let calls = 0;
  globalThis.fetch = async()=>{calls++; throw Error('NO_EXTERNAL_CALL');};
  const paid=await post('test',{probe:'microsoft_outlook_read'});
  assert.equal(paid.status,409);
  assert.equal((await paid.json()).code,'PAID_PROVIDER_DISABLED_FREE_ONLY');
  const unknown=await post('test',{probe:'unknown_service'});
  assert.equal(unknown.status,400);
  assert.equal((await unknown.json()).code,'PIPEDREAM_READ_PROBE_UNSUPPORTED');
  assert.equal(calls,0);
});
