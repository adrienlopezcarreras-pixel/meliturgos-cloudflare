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
  const allowed = await handleAuthenticatedCompanionMcp(req('tools/list', null, 'Bearer oauth-token'), config, oauth, {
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
