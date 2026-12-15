import test from 'node:test';
import assert from 'node:assert/strict';
import { CapabilityBus } from '../src/capabilities/capability-bus.js';
import { MCP_MODERN_VERSION } from '../src/mcp/capability-adapter.js';
import { MEL_CAPABILITY_MCP_SCOPE, verifyMelCapabilityCloudflareOAuthOwner } from '../src/devices/mel-capability-mcp-oauth.js';
import { dispatchMelCapabilityMcp, handleAuthenticatedMelCapabilityMcp } from '../src/devices/mel-capability-mcp-integration.js';

const resource = 'https://mel.example/mcp/capabilities';
const ownerSubject = 'github%3A325292704';
const modern = { _meta: { 'io.modelcontextprotocol/protocolVersion': MCP_MODERN_VERSION } };
const env = {
  MEL_CAPABILITY_MCP_HTTP_ENABLED: 'true',
  MEL_CAPABILITY_MCP_OAUTH_ENABLED: 'true',
  MEL_CAPABILITY_MCP_RESOURCE_URL: resource,
  MELITURGOS_USER: 'adrien',
  MCP_OAUTH_VALIDATION_MODE: 'service-binding',
  MCP_OAUTH_ISSUER: 'https://issuer.example',
  MCP_OAUTH_OWNER_SUB: ownerSubject
};
const request = (message, headers = {}) => new Request(resource, {
  method: 'POST',
  headers: { 'content-type': 'application/json', ...headers },
  body: JSON.stringify(message)
});
const identity = (scopes = ['companion:status', MEL_CAPABILITY_MCP_SCOPE]) =>
  async () => ({ authenticated: true, owner: true, scopes });
function fixture() {
  const bus = new CapabilityBus();
  let called = 0;
  let writeCalled = 0;
  let receivedContext = null;
  bus.discover({
    id: 'files.read', name: 'Read files', category: 'files', version: '1.0.0', provider: 'core',
    description: 'Read-only fixture', input_schema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'], additionalProperties: false },
    output_schema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false },
    risk: 'LOW', permissions: ['files.read'], health: 'HEALTHY', enabled: true
  }, async (_input, context) => { called++; receivedContext = context; return { value: 'ok' }; });
  bus.discover({
    id: 'files.write', name: 'Write files', category: 'files', version: '1.0.0', provider: 'core',
    description: 'Approval-gated fixture', input_schema: { type: 'object', properties: { value: { type: 'string' } }, required: ['value'], additionalProperties: false },
    output_schema: { type: 'object', properties: { ok: { type: 'boolean' } }, required: ['ok'], additionalProperties: false },
    risk: 'HIGH', permissions: ['files.write'], health: 'HEALTHY', enabled: true,
    approval: { required: true, scope: 'files.write.approve' }
  }, async () => { writeCalled++; return { ok: true }; });
  return { bus, called: () => called, writeCalled: () => writeCalled, context: () => receivedContext };
}

test('general capability MCP rejects disabled HTTP/OAuth flags before authentication', async () => {
  const f = fixture();
  let authCalls = 0;
  const disabled = await handleAuthenticatedMelCapabilityMcp(request({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: modern }),
    { ...env, MEL_CAPABILITY_MCP_HTTP_ENABLED: 'false' }, async () => { authCalls++; }, () => ({ bus: f.bus }));
  assert.equal(disabled.status, 404);
  assert.equal(authCalls, 0);
});

test('general capability MCP requires a verified owner and the dedicated full scope', async () => {
  const f = fixture();
  let runtimeCalls = 0;
  for (const verify of [
    async () => ({ authenticated: false, owner: false, scopes: [] }),
    async () => ({ authenticated: true, owner: false, scopes: [MEL_CAPABILITY_MCP_SCOPE] }),
    identity(['companion:status'])
  ]) {
    const response = await handleAuthenticatedMelCapabilityMcp(
      request({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: modern }), env, verify,
      () => { runtimeCalls++; return { bus: f.bus }; }
    );
    assert.equal(response.status, 401);
  }
  assert.equal(runtimeCalls, 0);
});

test('tools/list exposes the enabled CapabilityBus inventory using only server-derived permissions', async () => {
  const f = fixture();
  const response = await handleAuthenticatedMelCapabilityMcp(
    request({ jsonrpc: '2.0', id: 3, method: 'tools/list', params: modern }), env, identity(),
    () => ({ bus: f.bus })
  );
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).result.tools.map(tool => tool.name), ['files.read', 'files.write']);
});

test('tools/call runs through the canonical bus with owner, permissions and approval checks', async () => {
  const f = fixture();
  const read = await handleAuthenticatedMelCapabilityMcp(
    request({ jsonrpc: '2.0', id: 4, method: 'tools/call', params: { ...modern, name: 'files.read', arguments: { path: '/safe' } } }),
    env, identity(), () => ({ bus: f.bus })
  );
  assert.equal(read.status, 200);
  assert.equal((await read.json()).result.structuredContent.value, 'ok');
  assert.equal(f.called(), 1);
  assert.equal(f.context().owner, 'adrien');
  assert.deepEqual(f.context().permissions, ['files.read', 'files.write']);

  const denied = await handleAuthenticatedMelCapabilityMcp(
    request({ jsonrpc: '2.0', id: 5, method: 'tools/call', params: { ...modern, name: 'files.write', arguments: { value: 'x' } } }),
    env, identity(), () => ({ bus: f.bus })
  );
  assert.equal(denied.status, 200);
  const body = await denied.json();
  assert.equal(body.result.isError, true);
  assert.match(body.result.content[0].text, /EXPLICIT_APPROVAL_REQUIRED/);
});

test('MCP caller-supplied approval headers cannot self-approve protected capabilities', async () => {
  const f = fixture();
  for (const header of [
    { 'x-mel-approve-capability': 'files.write.approve' },
    { 'x-mel-approve-capability': 'files.write.approve,files.read' },
    { 'x-mel-approve-capability': 'unknown.scope' }
  ]) {
    const response = await handleAuthenticatedMelCapabilityMcp(
      request({ jsonrpc: '2.0', id: 6, method: 'tools/call', params: { ...modern, name: 'files.write', arguments: { value: 'x' } } }, header),
      env, identity(), () => ({ bus: f.bus })
    );
    assert.equal(response.status, 200);
    const body = await response.json();
    assert.equal(body.result.isError, true);
    assert.match(body.result.content[0].text, /EXPLICIT_APPROVAL_REQUIRED/);
  }
  assert.equal(f.called(), 0);
  assert.equal(f.writeCalled(), 0, 'approval-gated handler must never execute from a client-supplied header');
});

test('Cloudflare OAuth verifier requires exact resource, owner, expiry and both status/full scopes', async () => {
  const now = Math.floor(Date.now() / 1000);
  const tokenData = {
    audience: resource, userId: ownerSubject, expiresAt: now + 120,
    scope: ['companion:status', MEL_CAPABILITY_MCP_SCOPE]
  };
  const settings = { ...env, AUTH_SERVER: { validateToken: async (target, token) => {
    assert.equal(target, resource);
    assert.equal(token, 'owner-token');
    return tokenData;
  }}};
  const valid = await verifyMelCapabilityCloudflareOAuthOwner(
    new Request(resource, { headers: { authorization: 'Bearer owner-token' } }), settings
  );
  assert.deepEqual(valid, { authenticated: true, owner: true, scopes: ['companion:status', MEL_CAPABILITY_MCP_SCOPE] });
  for (const override of [
    { userId: 'other-owner' }, { audience: 'https://attacker.example' },
    { expiresAt: now }, { scope: ['companion:status'] }
  ]) {
    const invalid = await verifyMelCapabilityCloudflareOAuthOwner(
      new Request(resource, { headers: { authorization: 'Bearer owner-token' } }),
      { ...settings, AUTH_SERVER: { validateToken: async () => ({ ...tokenData, ...override }) } }
    );
    assert.deepEqual(invalid, { authenticated: false, owner: false, scopes: [] });
  }
  const disabled = await verifyMelCapabilityCloudflareOAuthOwner(
    new Request(resource, { headers: { authorization: 'Bearer owner-token' } }),
    { ...settings, MEL_CAPABILITY_MCP_OAUTH_ENABLED: 'false' }
  );
  assert.deepEqual(disabled, { authenticated: false, owner: false, scopes: [] });
});

test('dispatcher advertises OAuth resource metadata and enforces the exact configured endpoint', async () => {
  const metadataUrl = 'https://mel.example/.well-known/oauth-protected-resource/mcp/capabilities';
  const metadata = await dispatchMelCapabilityMcp(new Request(metadataUrl), env);
  assert.equal(metadata.status, 200);
  assert.equal((await metadata.json()).scopes_supported.includes(MEL_CAPABILITY_MCP_SCOPE), true);
  const wrongOrigin = await dispatchMelCapabilityMcp(new Request('https://attacker.example/mcp/capabilities'), env);
  assert.equal(wrongOrigin.status, 404);
  const disabled = await dispatchMelCapabilityMcp(new Request(resource), { ...env, MEL_CAPABILITY_MCP_HTTP_ENABLED: 'false' });
  assert.equal(disabled.status, 404);
});

test('dispatcher returns 405 for non-POST requests to the protected endpoint', async () => {
  const response = await dispatchMelCapabilityMcp(new Request(resource, { method: 'GET' }), env);
  assert.equal(response.status, 405);
});
