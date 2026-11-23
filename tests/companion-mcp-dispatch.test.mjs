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
  assert.equal((await res.json()).resource, env.MCP_RESOURCE_URL);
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
