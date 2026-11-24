import test from 'node:test';
import assert from 'node:assert/strict';
import { dispatchCompanionMcp } from '../src/devices/companion-mcp-integration.js';

const env = {
  MCP_RESOURCE_URL: 'https://mel.example/mcp',
  MCP_OAUTH_ISSUER: 'https://login.example'
};
const callbacks = {
  observe: async () => ({ computer_id: 'pc-1', snapshot: {}, image_base64: 'aGVsbG8=', image_mime_type: 'image/png' }),
  act: async () => ({ request_id: 'a'.repeat(32), status: 'pending_native_confirmation' }),
  awaitProposal: async () => ({ status: 'REPORTED_COMPLETED', visually_verified: false }),
  halt: async () => ({ halted: true, rearm: 'LOCAL_PC_ONLY' })
};
const call = (method='tools/list', params=undefined) => new Request('https://mel.example/mcp', {
  method: 'POST', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) })
});
const owner = scopes => async () => ({ authenticated: true, owner: true, scopes });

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
  const res = await dispatchCompanionMcp(call('ping'), env,
    async () => ({ authenticated: false, owner: false }));
  assert.equal(res.status, 401);
});

test('dispatcher exposes four control tools only with the verified control scope and complete handlers', async () => {
  for (const [scopes, handlers, expected] of [
    [['companion:status'], callbacks, ['mel_companion_status']],
    [['companion:status', 'companion:control'], {}, ['mel_companion_status','mel_observe','mel_act','mel_await','mel_halt']],
    [['companion:status', 'companion:control'], callbacks, ['mel_companion_status','mel_observe','mel_act','mel_await','mel_halt']]
  ]) {
    const res = await dispatchCompanionMcp(call(), env, owner(scopes), handlers);
    assert.equal(res.status, 200);
    const names = (await res.json()).result.tools.map(tool => tool.name);
    assert.deepEqual(names, expected);
  }
});

test('dispatcher never invokes a control callback without verified companion:control scope', async () => {
  let invoked = false;
  const res = await dispatchCompanionMcp(call('tools/call', {
    name: 'mel_act',
    arguments: { computer_id: 'pc-1', idempotency_key: 'request-123',
      action: 'windows.input.click', payload: { x: 10, y: 10 } }
  }), env, owner(['companion:status']), {
    ...callbacks,
    act: async () => { invoked = true; return callbacks.act(); }
  });
  assert.equal(res.status, 403);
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
