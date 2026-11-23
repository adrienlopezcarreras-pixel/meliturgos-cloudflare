import test from 'node:test';
import assert from 'node:assert/strict';
import { handleAuthenticatedCompanionMcp } from '../src/devices/companion-mcp-integration.js';

const request = () => new Request('https://mel.test/mcp', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/call',
    params: { name: 'mel_companion_status', arguments: {} } })
});
const env = {
  MCP_RESOURCE_URL: 'https://mel.test/mcp',
  DB: { prepare: () => ({ all: async () => ({
    results: [{ name: 'Windows', halted: 0, last_seen_at: Date.now() - 1000 }]
  }) }) }
};

test('MCP integration refuses to run without OAuth configuration', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env);
  assert.equal(response.status, 401);
});

test('MCP integration refuses invalid OAuth identities', async () => {
  for (const identity of [null, {}, { authenticated: true },
    { owner: true }, { authenticated: false, owner: true }]) {
    const response = await handleAuthenticatedCompanionMcp(request(), env,
      async () => identity);
    assert.equal(response.status, 401);
  }
});

test('MCP integration fails closed when OAuth verifier throws', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env,
    async () => { throw new Error('SECRET'); });
  assert.equal(response.status, 401);
  assert.ok(!(await response.text()).includes('SECRET'));
});

test('MCP integration reads actual D1 status after verified owner identity', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env,
    async () => ({ authenticated: true, owner: true }));
  assert.equal(response.status, 200);
  const result = await response.json();
  const status = JSON.parse(result.result.content[0].text);
  assert.equal(status.devices[0].name, 'Windows');
  assert.equal(status.devices[0].online, true);
});

test('MCP integration returns OAuth resource discovery challenge', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env,
    async () => ({ authenticated: false, owner: false }));
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('www-authenticate'),
    'Bearer resource_metadata="https://mel.test/.well-known/oauth-protected-resource/mcp"');
});

test('MCP integration refuses an unauthenticated request if resource URL is absent', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), { DB: env.DB },
    async () => ({ authenticated: false, owner: false }));
  assert.equal(response.status, 503);
});
