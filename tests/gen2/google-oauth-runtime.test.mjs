import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

import { createGoogleAccessTokenResolver, createGoogleOAuthRuntime } from '../../src/connectors/google-oauth-runtime.js';
import { maybeHandleGoogleOAuthApi } from '../../src/api/google-oauth-api.js';

class TransactionVault {
  constructor() { this.rows = new Map(); }
  key(owner, connector, state) { return owner + '::' + connector + '::' + state; }
  async put({ owner, connector_id, state, record }) {
    this.rows.set(this.key(owner, connector_id, state), structuredClone(record));
  }
  async take({ owner, connector_id, state }) {
    const key = this.key(owner, connector_id, state);
    const row = this.rows.get(key);
    if (!row) return null;
    this.rows.delete(key);
    return structuredClone(row);
  }
}

class TokenVault {
  constructor() { this.rows = new Map(); }
  key(owner, connector) { return owner + '::' + connector; }
  async put({ owner, connector_id, token_set }) {
    this.rows.set(this.key(owner, connector_id), structuredClone(token_set));
  }
  async get({ owner, connector_id }) {
    const row = this.rows.get(this.key(owner, connector_id));
    return row ? structuredClone(row) : null;
  }
  async delete({ owner, connector_id }) {
    return this.rows.delete(this.key(owner, connector_id));
  }
}

function memoryVaults() {
  const transactionVault = new TransactionVault();
  const tokenVault = new TokenVault();
  return {
    transactionVault,
    tokenVault,
    accessTokenResolver() {
      return async (connectorId, context = {}) => {
        const row = await tokenVault.get({ owner: context.owner, connector_id: connectorId });
        return row?.access_token || '';
      };
    },
  };
}

function env() {
  return {
    MELITURGOS_USER: 'adrien',
    GOOGLE_OAUTH_CLIENT_ID: 'google-client-id',
    GOOGLE_OAUTH_CLIENT_SECRET: 'google-client-secret',
    MEL_PUBLIC_ORIGIN: 'https://mel.example',
  };
}

function fixture() {
  const calls = [];
  const vaults = memoryVaults();
  const fetcher = async (url, init = {}) => {
    const href = String(url);
    calls.push({ url: href, init });
    if (href === 'https://oauth2.googleapis.com/token') {
      const form = new URLSearchParams(String(init.body || ''));
      if (form.get('grant_type') === 'authorization_code') {
        return Response.json({
          access_token: 'access-secret-1',
          refresh_token: 'refresh-secret-1',
          token_type: 'Bearer',
          expires_in: 3600,
          scope: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.compose',
            'https://www.googleapis.com/auth/gmail.send',
            'https://www.googleapis.com/auth/calendar.events.readonly',
            'https://www.googleapis.com/auth/tasks.readonly',
          ].join(' '),
        });
      }
      if (form.get('grant_type') === 'refresh_token') {
        return Response.json({
          access_token: 'access-secret-2',
          token_type: 'Bearer',
          expires_in: 7200,
          scope: [
            'https://www.googleapis.com/auth/gmail.readonly',
            'https://www.googleapis.com/auth/gmail.compose',
            'https://www.googleapis.com/auth/gmail.send',
            'https://www.googleapis.com/auth/calendar.events',
            'https://www.googleapis.com/auth/tasks',
          ].join(' '),
        });
      }
    }
    if (href === 'https://oauth2.googleapis.com/revoke') {
      return new Response('', { status: 200 });
    }
    throw new Error('UNEXPECTED_FETCH:' + href);
  };
  const runtime = createGoogleOAuthRuntime({ env: env(), fetcher, vaults });
  return { runtime, calls, vaults, fetcher };
}

test('Google OAuth begin uses fixed Google endpoints, PKCE and exact connector callback', async () => {
  const { runtime } = fixture();
  const result = await runtime.oauth.begin({
    connector_id: 'gmail',
    optional_scopes: [
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/gmail.send',
    ],
  }, { owner: 'adrien' });

  const url = new URL(result.authorization_url);
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.pathname, '/o/oauth2/v2/auth');
  assert.equal(url.searchParams.get('client_id'), 'google-client-id');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://mel.example/api/gen2/oauth/google/gmail/callback');
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('access_type'), 'offline');
  assert.equal(url.searchParams.get('prompt'), 'consent');
  assert.equal(url.searchParams.get('include_granted_scopes'), 'true');
  assert.deepEqual(result.scopes, [
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.send',
  ]);
});

test('Google OAuth callback stores tokens in vault but returns only safe status', async () => {
  const { runtime, vaults } = fixture();
  const begun = await runtime.oauth.begin({
    connector_id: 'gmail',
    optional_scopes: [
      'https://www.googleapis.com/auth/gmail.compose',
      'https://www.googleapis.com/auth/gmail.send',
    ],
  }, { owner: 'adrien' });
  const state = new URL(begun.authorization_url).searchParams.get('state');

  const result = await runtime.oauth.callback({
    connector_id: 'gmail',
    state,
    code: 'provider-code',
  }, { owner: 'adrien' });

  assert.equal(result.authorized, true);
  assert.equal(result.refreshable, true);
  assert.equal(JSON.stringify(result).includes('access-secret'), false);
  assert.equal(JSON.stringify(result).includes('refresh-secret'), false);

  const stored = await vaults.tokenVault.get({ owner: 'adrien', connector_id: 'gmail' });
  assert.equal(stored.access_token, 'access-secret-1');
  assert.equal(stored.refresh_token, 'refresh-secret-1');

  const status = await runtime.status('gmail', { owner: 'adrien' });
  assert.equal(status.authorized, true);
  assert.equal(status.refreshable, true);
  assert.equal(JSON.stringify(status).includes('access-secret'), false);
  assert.equal(JSON.stringify(status).includes('refresh-secret'), false);
});

test('Google refresh accepts the shared read-only Calendar and Tasks scopes already present in an existing Gmail grant', async () => {
  const { runtime, vaults } = fixture();
  await vaults.tokenVault.put({
    owner: 'adrien',
    connector_id: 'gmail',
    token_set: {
      access_token: 'expired-access',
      refresh_token: 'refresh-secret-1',
      token_type: 'Bearer',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.compose',
        'https://www.googleapis.com/auth/gmail.send',
        'https://www.googleapis.com/auth/calendar.events.readonly',
        'https://www.googleapis.com/auth/tasks.readonly',
      ],
      expires_at: Date.now() - 1,
    },
  });
  const token = await runtime.accessTokenResolver('gmail', { owner: 'adrien' });
  assert.equal(token, 'access-secret-2');
  const stored = await vaults.tokenVault.get({ owner: 'adrien', connector_id: 'gmail' });
  assert.equal(stored.scopes.includes('https://www.googleapis.com/auth/calendar.events.readonly'), true);
  assert.equal(stored.scopes.includes('https://www.googleapis.com/auth/tasks.readonly'), true);
});

test('Google access-token resolver automatically refreshes an expiring token', async () => {
  const { runtime, vaults, calls } = fixture();
  await vaults.tokenVault.put({
    owner: 'adrien',
    connector_id: 'gmail',
    token_set: {
      access_token: 'old-access',
      refresh_token: 'refresh-secret-1',
      token_type: 'Bearer',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/gmail.compose',
        'https://www.googleapis.com/auth/gmail.send',
      ],
      expires_at: Date.now() - 1,
    },
  });

  const resolved = await runtime.accessTokenResolver('gmail', { owner: 'adrien' });
  assert.equal(resolved, 'access-secret-2');
  assert.equal(calls.some(call => {
    if (call.url !== 'https://oauth2.googleapis.com/token') return false;
    return new URLSearchParams(String(call.init.body || '')).get('grant_type') === 'refresh_token';
  }), true);
});

test('Google Contacts OAuth requests only the dedicated contacts.readonly scope', async () => {
  const { runtime } = fixture();
  const result = await runtime.oauth.begin({
    connector_id: 'google-contacts',
  }, { owner: 'adrien' });
  const url = new URL(result.authorization_url);
  assert.equal(url.origin, 'https://accounts.google.com');
  assert.equal(url.searchParams.get('redirect_uri'), 'https://mel.example/api/gen2/oauth/google/google-contacts/callback');
  assert.deepEqual(result.scopes, [
    'https://www.googleapis.com/auth/contacts.readonly',
  ]);
});

test('Google Contacts reuses a shared Google token only when contacts.readonly was granted', async () => {
  const { runtime, vaults } = fixture();
  await vaults.tokenVault.put({
    owner: 'adrien',
    connector_id: 'gmail',
    token_set: {
      access_token: 'contacts-shared-access',
      refresh_token: 'contacts-shared-refresh',
      token_type: 'Bearer',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/contacts.readonly',
      ],
      expires_at: Date.now() + 300_000,
    },
  });
  const status = await runtime.status('google-contacts', { owner: 'adrien' });
  assert.equal(status.authorized, true);
  assert.equal(status.token_source, 'shared_google_grant');
  assert.ok(status.scopes.includes('https://www.googleapis.com/auth/contacts.readonly'));
  assert.equal(
    await runtime.accessTokenResolver('google-contacts', { owner: 'adrien' }),
    'contacts-shared-access',
  );

  await vaults.tokenVault.put({
    owner: 'adrien',
    connector_id: 'gmail',
    token_set: {
      access_token: 'gmail-only-access',
      refresh_token: 'gmail-only-refresh',
      token_type: 'Bearer',
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      expires_at: Date.now() + 300_000,
    },
  });
  const denied = await runtime.status('google-contacts', { owner: 'adrien' });
  assert.equal(denied.authorized, false);
  assert.equal(denied.token_source, 'none');
  assert.equal(await runtime.accessTokenResolver('google-contacts', { owner: 'adrien' }), '');
});

test('Google Contacts OAuth API exposes the dedicated begin and status routes', async () => {
  const { runtime } = fixture();
  const beginRequest = new Request('https://mel.example/api/gen2/oauth/google/google-contacts/begin', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  const beginResponse = await maybeHandleGoogleOAuthApi(
    beginRequest,
    env(),
    new URL(beginRequest.url),
    { runtime },
  );
  assert.equal(beginResponse.status, 200);
  const begin = await beginResponse.json();
  assert.equal(begin.ok, true);
  assert.equal(begin.connector_id, 'google-contacts');
  assert.deepEqual(begin.scopes, ['https://www.googleapis.com/auth/contacts.readonly']);
  assert.equal(
    new URL(begin.authorization_url).searchParams.get('redirect_uri'),
    'https://mel.example/api/gen2/oauth/google/google-contacts/callback',
  );

  const statusRequest = new Request('https://mel.example/api/gen2/oauth/google/google-contacts/status', {
    method: 'GET',
  });
  const statusResponse = await maybeHandleGoogleOAuthApi(
    statusRequest,
    env(),
    new URL(statusRequest.url),
    { runtime },
  );
  assert.equal(statusResponse.status, 200);
  assert.equal((await statusResponse.json()).authorized, false);
});

test('Google Drive refreshes an expired shared Gmail grant instead of requiring re-consent', async () => {
  const { runtime, vaults, calls } = fixture();
  await vaults.tokenVault.put({
    owner: 'adrien',
    connector_id: 'gmail',
    token_set: {
      access_token: 'expired-shared-access',
      refresh_token: 'shared-google-refresh',
      token_type: 'Bearer',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/drive.file',
      ],
      expires_at: Date.now() - 1,
    },
  });

  const status = await runtime.status('google-drive', { owner: 'adrien' });
  assert.equal(status.authorized, true);
  assert.equal(status.refreshable, true);
  assert.equal(status.token_source, 'shared_google_grant');

  const token = await runtime.accessTokenResolver('google-drive', { owner: 'adrien' });
  assert.equal(token, 'access-secret-2');
  assert.equal(calls.some(call => {
    if (call.url !== 'https://oauth2.googleapis.com/token') return false;
    const form = new URLSearchParams(String(call.init.body || ''));
    return form.get('grant_type') === 'refresh_token';
  }), true);

  const stored = await vaults.tokenVault.get({ owner: 'adrien', connector_id: 'gmail' });
  assert.equal(stored.refresh_token, 'shared-google-refresh');
  assert.equal(stored.scopes.includes('https://www.googleapis.com/auth/drive.file'), true);
});

test('Google access-token resolver reuses another Google token only when target required scopes are granted', async () => {
  const { runtime, vaults } = fixture();
  await vaults.tokenVault.put({
    owner: 'adrien',
    connector_id: 'gmail',
    token_set: {
      access_token: 'shared-google-access',
      refresh_token: 'shared-google-refresh',
      token_type: 'Bearer',
      scopes: [
        'https://www.googleapis.com/auth/gmail.readonly',
        'https://www.googleapis.com/auth/calendar.events',
        'https://www.googleapis.com/auth/tasks',
        'https://www.googleapis.com/auth/drive.file',
      ],
      expires_at: Date.now() + 300_000,
    },
  });

  assert.equal(
    await runtime.accessTokenResolver('google-calendar', { owner: 'adrien' }),
    'shared-google-access',
  );
  assert.equal(
    await runtime.accessTokenResolver('google-tasks', { owner: 'adrien' }),
    'shared-google-access',
  );
  assert.equal(
    await runtime.accessTokenResolver('google-drive', { owner: 'adrien' }),
    'shared-google-access',
  );
  const tasksStatus = await runtime.status('google-tasks', { owner: 'adrien' });
  assert.equal(tasksStatus.authorized, true);
  assert.equal(tasksStatus.token_source, 'shared_google_grant');
  assert.equal(tasksStatus.scopes.includes('https://www.googleapis.com/auth/tasks'), true);
  assert.equal(JSON.stringify(tasksStatus).includes('shared-google-access'), false);

  await vaults.tokenVault.put({
    owner: 'adrien',
    connector_id: 'gmail',
    token_set: {
      access_token: 'gmail-only-access',
      token_type: 'Bearer',
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      expires_at: Date.now() + 300_000,
    },
  });

  assert.equal(
    await runtime.accessTokenResolver('google-calendar', { owner: 'adrien' }),
    '',
  );
});

test('Gmail full-access API requests the shared Google suite read/write scopes', async () => {
  const f = fixture();
  const request = new Request('https://mel.example/api/gen2/oauth/google/gmail/begin', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ full_access: true }),
  });
  const response = await maybeHandleGoogleOAuthApi(request, env(), new URL(request.url), { runtime: f.runtime });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.scopes, [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.events.readonly',
    'https://www.googleapis.com/auth/drive.file',
    'https://www.googleapis.com/auth/gmail.compose',
    'https://www.googleapis.com/auth/gmail.readonly',
    'https://www.googleapis.com/auth/gmail.send',
    'https://www.googleapis.com/auth/tasks',
    'https://www.googleapis.com/auth/tasks.readonly',
  ]);
});

test('Google OAuth API full-access begin requests declared optional scopes and never accepts arbitrary connector', async () => {
  const f = fixture();
  const request = new Request('https://mel.example/api/gen2/oauth/google/google-calendar/begin', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ full_access: true }),
  });
  const response = await maybeHandleGoogleOAuthApi(request, env(), new URL(request.url), { runtime: f.runtime });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  assert.deepEqual(body.scopes, [
    'https://www.googleapis.com/auth/calendar.events',
    'https://www.googleapis.com/auth/calendar.events.readonly',
  ]);

  const bad = new Request('https://mel.example/api/gen2/oauth/google/evil/begin', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{}',
  });
  const denied = await maybeHandleGoogleOAuthApi(bad, env(), new URL(bad.url), { runtime: f.runtime });
  assert.equal(denied.status, 404);
  assert.equal((await denied.json()).code, 'GOOGLE_OAUTH_CONNECTOR_UNSUPPORTED');
});

test('OAuth revoke API requires exact explicit approval and never leaks token material', async () => {
  const f = fixture();
  await f.vaults.tokenVault.put({
    owner: 'adrien',
    connector_id: 'gmail',
    token_set: {
      access_token: 'access-secret',
      refresh_token: 'refresh-secret',
      token_type: 'Bearer',
      scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
      expires_at: Date.now() + 100000,
    },
  });

  const deniedReq = new Request('https://mel.example/api/gen2/oauth/google/gmail/revoke', { method: 'POST' });
  const denied = await maybeHandleGoogleOAuthApi(deniedReq, env(), new URL(deniedReq.url), { runtime: f.runtime });
  assert.equal(denied.status, 409);
  assert.equal((await denied.json()).code, 'EXPLICIT_APPROVAL_REQUIRED');

  const approvedReq = new Request('https://mel.example/api/gen2/oauth/google/gmail/revoke', {
    method: 'POST',
    headers: { 'x-mel-approve-capability': 'oauth.google.gmail.revoke' },
  });
  const approved = await maybeHandleGoogleOAuthApi(approvedReq, env(), new URL(approvedReq.url), { runtime: f.runtime });
  assert.equal(approved.status, 200);
  const body = await approved.json();
  assert.equal(body.ok, true);
  assert.equal(body.revoked, true);
  assert.equal(JSON.stringify(body).includes('access-secret'), false);
  assert.equal(JSON.stringify(body).includes('refresh-secret'), false);
  assert.equal(await f.vaults.tokenVault.get({ owner: 'adrien', connector_id: 'gmail' }), null);
});

test('router propagates request-scoped capability approvals into CapabilityBus context', async () => {
  const source = await readFile(new URL('../../src/router.js', import.meta.url), 'utf8');
  assert.match(source, /approvedCapabilitiesFromRequest\(request\)/);
  assert.match(source, /capabilityContext\(env, request, ctx\)/);
  assert.match(source, /maybeHandleGoogleOAuthApi\(request, env, url\)/);
});


test('Google browser callback returns to the persistent connections interface', async () => {
  const f = fixture();
  const begun = await f.runtime.oauth.begin({
    connector_id: 'gmail',
    optional_scopes: ['https://www.googleapis.com/auth/gmail.send'],
  }, { owner: 'adrien' });
  const state = new URL(begun.authorization_url).searchParams.get('state');
  const request = new Request('https://mel.example/api/gen2/oauth/google/gmail/callback?state=' + encodeURIComponent(state) + '&code=provider-code', {
    method: 'GET',
    headers: { accept: 'text/html' },
  });
  const response = await maybeHandleGoogleOAuthApi(request, env(), new URL(request.url), { runtime: f.runtime });
  assert.equal(response.status, 303);
  assert.equal(response.headers.get('location'), '/professor?view=connections&oauth=connected&connector=gmail');
});

test('Google OAuth API derives public origin from the live HTTPS request when Worker origin env is absent', async () => {
  const request = new Request('https://meliturgos.example/api/gen2/oauth/google/gmail/begin', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ full_access: true }),
  });
  const response = await maybeHandleGoogleOAuthApi(request, {
    MELITURGOS_USER: 'adrien',
    GOOGLE_OAUTH_CLIENT_ID: 'google-client-id',
    GOOGLE_OAUTH_CLIENT_SECRET: 'google-client-secret',
  }, new URL(request.url), {
    vaults: memoryVaults(),
    fetcher: async () => { throw new Error('not called'); },
  });
  assert.equal(response.status, 200);
  const body = await response.json();
  assert.equal(body.ok, true);
  const authorization = new URL(body.authorization_url);
  assert.equal(
    authorization.searchParams.get('redirect_uri'),
    'https://meliturgos.example/api/gen2/oauth/google/gmail/callback',
  );
});


test('Google capability token resolver accepts the canonical backup-derived OAuth vault', async () => {
  const calls = [];
  const vaults = {
    accessTokenResolver() {
      return async (connectorId, context) => {
        calls.push({ connectorId, owner: context.owner });
        return 'vault-access-token';
      };
    },
  };
  const resolver = createGoogleAccessTokenResolver({
    DB: {},
    MEL_BACKUP_ENCRYPTION_KEY_ID: 'backup-key-v1',
    MEL_BACKUP_ENCRYPTION_KEY_B64: Buffer.alloc(32, 7).toString('base64'),
  }, { vaults });

  assert.equal(typeof resolver, 'function');
  assert.equal(await resolver('gmail', { owner: 'adrien' }), 'vault-access-token');
  assert.deepEqual(calls, [{ connectorId: 'gmail', owner: 'adrien' }]);
});

test('Google capability token resolver fails closed on partial backup-vault configuration', () => {
  assert.throws(
    () => createGoogleAccessTokenResolver({
      DB: {},
      MEL_BACKUP_ENCRYPTION_KEY_ID: 'backup-key-v1',
    }),
    /OAUTH_VAULT_RECOVERY_CONFIGURATION_INCOMPLETE/,
  );
});

test('Google canonical resolver refreshes using the current owner encrypted app configuration', async () => {
  const { vaults, calls, fetcher } = fixture();
  for (const owner of ['adrien', 'second-owner']) {
    await vaults.tokenVault.put({ owner, connector_id: 'oauth-app-google', token_set: {
      client_id: owner + '-client-id', client_secret: owner + '-client-secret',
    } });
    await vaults.tokenVault.put({ owner, connector_id: 'gmail', token_set: {
      access_token: 'expired', refresh_token: owner + '-refresh', expires_at: Date.now() - 1000,
      scopes: ['https://www.googleapis.com/auth/gmail.readonly', 'https://www.googleapis.com/auth/gmail.compose', 'https://www.googleapis.com/auth/gmail.send'],
    } });
  }
  const resolver = createGoogleAccessTokenResolver({
    DB: {}, MEL_PUBLIC_ORIGIN: 'https://mel.example',
    MEL_BACKUP_ENCRYPTION_KEY_ID: 'fixture-key',
    MEL_BACKUP_ENCRYPTION_KEY_B64: Buffer.alloc(32, 7).toString('base64'),
  }, { vaults, fetcher });
  for (const owner of ['adrien', 'second-owner']) {
    assert.equal(await resolver('gmail', { owner }), 'access-secret-2');
  }
  assert.equal(calls.length, 2);
  for (const [i, owner] of ['adrien', 'second-owner'].entries()) {
    const form = new URLSearchParams(calls[i].init.body);
    assert.equal(form.get('client_id'), owner + '-client-id');
    assert.equal(form.get('client_secret'), owner + '-client-secret');
    assert.equal(form.get('refresh_token'), owner + '-refresh');
  }
  assert.equal(await resolver('gmail', { owner: 'unconfigured-owner' }), '');
});

test('Google refuses expired nonrefreshable grants and prefers a valid scoped shared grant', async () => {
  const { runtime, vaults, calls } = fixture();
  const scope = 'https://www.googleapis.com/auth/drive.file';
  await vaults.tokenVault.put({ owner: 'adrien', connector_id: 'google-drive', token_set: {
    access_token: 'expired', expires_at: Date.now() - 1000, scopes: [scope],
  } });
  assert.equal(await runtime.accessTokenResolver('google-drive', { owner: 'adrien' }), '');
  assert.equal((await runtime.status('google-drive', { owner: 'adrien' })).authorized, false);
  await vaults.tokenVault.put({ owner: 'adrien', connector_id: 'gmail', token_set: {
    access_token: 'valid-shared', expires_at: Date.now() + 300000, scopes: [scope],
  } });
  assert.equal(await runtime.accessTokenResolver('google-drive', { owner: 'adrien' }), 'valid-shared');
  assert.equal((await runtime.status('google-drive', { owner: 'adrien' })).token_source, 'shared_google_grant');
  await vaults.tokenVault.put({ owner: 'adrien', connector_id: 'google-drive', token_set: {
    access_token: 'wrong-scope', expires_at: Date.now() + 300000, scopes: ['https://www.googleapis.com/auth/gmail.readonly'],
  } });
  assert.equal(await runtime.accessTokenResolver('google-drive', { owner: 'adrien' }), 'valid-shared');
  assert.equal(calls.length, 0);
});

test('Google never emits an expired bearer after refresh if the vault still returns the previous token', async () => {
  for (const target of ['gmail', 'google-drive']) {
    const {runtime,vaults,calls} = fixture();
    await vaults.tokenVault.put({owner:'adrien',connector_id:'gmail',token_set:{
      access_token:'expired-fixture',refresh_token:'refresh-fixture',expires_at:Date.now()-10000,
      scopes:['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/drive.file'],
    }});
    // Simulate stale read-after-write: the refresh succeeds but the read
    // remains on the previous record.
    vaults.tokenVault.put = async () => {};
    assert.equal(await runtime.accessTokenResolver(target,{owner:'adrien'}),'');
    assert.equal(calls.length,1);
  }
});
test('Google shared grants remain usable until actual expiry when not refreshable', async () => {
  const {runtime,vaults,calls} = fixture();
  await vaults.tokenVault.put({owner:'adrien',connector_id:'gmail',token_set:{
    access_token:'still-valid',expires_at:Date.now()+30000,
    scopes:['https://www.googleapis.com/auth/gmail.readonly','https://www.googleapis.com/auth/drive.file'],
  }});
  assert.equal(await runtime.accessTokenResolver('google-drive',{owner:'adrien'}),'still-valid');
  assert.equal((await runtime.status('google-drive',{owner:'adrien'})).authorized,true);
  assert.equal(calls.length,0);
});
