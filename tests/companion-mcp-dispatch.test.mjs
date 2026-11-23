import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchCompanionMcp } from '../src/devices/companion-mcp-integration.js';

const env = {
  MCP_RESOURCE_URL: 'https://mel.example/mcp',
  MCP_OAUTH_ISSUER: 'https://login.example'
};

test('dispatcher fails closed without configured resource URL', async () => {
  const res = await dispatchCompanionMcp(new Request('https://mel.example/mcp'), {});
  assert.equal(res.status, 503);
});

test('dispatcher serves protected-resource metadata only at expected origin', async () => {
  const res = await dispatchCompanionMcp(new Request('https://mel.example/.well-known/oauth-protected-resource/mcp'), env);
  assert.equal(res.status, 200);
  const metadata = await res.json();
  assert.equal(metadata.resource, env.MCP_RESOURCE_URL);
  assert.deepEqual(metadata.scopes_supported, ['companion:status', 'companion:control']);
  const other = await dispatchCompanionMcp(new Request('https://other.example/.well-known/oauth-protected-resource/mcp'), env);
  assert.equal(other.status, 404);
});

test('dispatcher rejects unrecognized paths', async () => {
  const res = await dispatchCompanionMcp(new Request('https://mel.example/admin'), env);
  assert.equal(res.status, 404);
});

test('dispatcher requires verified owner on MCP endpoint', async () => {
  const res = await dispatchCompanionMcp(new Request('https://mel.example/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
  }), env, async () => ({ authenticated: false, owner: false }));
  assert.equal(res.status, 401);
});

test('dispatcher exposes proposal only with verified control scope and an explicit server callback', async () => {
  const listing = () => new Request('https://mel.example/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 7, method: 'tools/list' })
  });
  const propose = async () => ({ request_id: 'a'.repeat(32), status: 'pending_native_confirmation' });
  for (const [scopes, callback, expected] of [
    [['companion:status'], propose, false],
    [['companion:status', 'companion:control'], undefined, false],
    [['companion:status', 'companion:control'], propose, true]
  ]) {
    const res = await dispatchCompanionMcp(listing(), env,
      async () => ({ authenticated: true, owner: true, scopes }), callback);
    assert.equal(res.status, 200);
    const names = (await res.json()).result.tools.map(tool => tool.name);
    assert.equal(names.includes('mel_companion_propose'), expected);
  }
});

test('dispatcher never invokes proposal callback without verified owner authorization', async () => {
  let invoked = false;
  const request = new Request('https://mel.example/mcp', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 8, method: 'tools/call',
      params: { name: 'mel_companion_propose',
        arguments: { computer_id: 'pc-1', action: 'windows.input.click', payload: { x: 10, y: 10 } } } })
  });
  const res = await dispatchCompanionMcp(request, env,
    async () => ({ authenticated: true, owner: true, scopes: ['companion:status'] }),
    async () => { invoked = true; return { request_id: 'a'.repeat(32), status: 'pending_native_confirmation' }; });
  assert.equal(res.status, 400);
  assert.equal(invoked, false);
});


test('dispatcher rejects insecure and malformed resource configuration', async () => {
  for (const resource of ['http://mel.example/mcp', 'https://user:pass@mel.example/mcp',
    'https://mel.example/mcp#fragment', 'https://mel.example/admin', 'not-a-url']) {
    const res = await dispatchCompanionMcp(new Request('https://mel.example/mcp'),
      { ...env, MCP_RESOURCE_URL: resource });
    assert.equal(res.status, 503, resource);
  }
});

test('dispatcher does not invoke OAuth verifier for cross-origin requests', async () => {
  let verified = false;
  const res = await dispatchCompanionMcp(new Request('https://attacker.example/mcp'), env,
    async () => { verified = true; return { authenticated: true, owner: true }; });
  assert.equal(res.status, 404);
  assert.equal(verified, false);
});


test('OAuth metadata refuses missing or insecure authorization server', async () => {
  for (const issuer of [undefined, 'http://login.example',
    'https://user:secret@login.example', 'https://login.example/#fragment']) {
    const res = await dispatchCompanionMcp(
      new Request('https://mel.example/.well-known/oauth-protected-resource/mcp'),
      { ...env, MCP_OAUTH_ISSUER: issuer });
    assert.equal(res.status, 503, String(issuer));
  }
});
