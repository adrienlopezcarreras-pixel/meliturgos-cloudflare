import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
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

test('MCP control is hidden unless verified OAuth scope and server callback are both present', async () => {
  const listing = () => new Request('https://mel.test/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/list' })
  });
  const propose = async () => ({ request_id: 'a'.repeat(32), status: 'pending_native_confirmation' });
  for (const [scopes, callback, expected] of [
    [['companion:status'], propose, false],
    [['companion:status', 'companion:control'], undefined, false],
    [['companion:status', 'companion:control'], propose, true]
  ]) {
    const res = await handleAuthenticatedCompanionMcp(listing(), env,
      async () => ({ authenticated: true, owner: true, scopes }), callback);
    assert.equal(res.status, 200);
    const names = (await res.json()).result.tools.map(t => t.name);
    assert.equal(names.includes('mel_companion_propose'), expected);
  }
});

test('authorized MCP proposal queues a request without claiming execution', async () => {
  let submitted;
  const click = new Request('https://mel.test/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 9, method: 'tools/call',
      params: { name: 'mel_companion_propose',
        arguments: { computer_id: 'pc-1', action: 'windows.input.click',
          payload: { x: 320, y: 240 } } } })
  });
  const res = await handleAuthenticatedCompanionMcp(click, env,
    async () => ({ authenticated: true, owner: true,
      scopes: ['companion:status', 'companion:control'] }),
    async proposal => {
      submitted = proposal;
      return { request_id: 'b'.repeat(32), status: 'pending_native_confirmation' };
    });
  assert.equal(res.status, 200);
  assert.deepEqual(submitted, { computer_id: 'pc-1', action: 'windows.input.click',
    payload: { x: 320, y: 240 } });
  const data = JSON.parse((await res.json()).result.content[0].text);
  assert.equal(data.status, 'pending_native_confirmation');
  assert.equal(data.executed, false);
  assert.equal(data.verified, false);
});

test('MCP proposal rejects invalid coordinates before reaching the relay', async () => {
  let called = false;
  const click = new Request('https://mel.test/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 10, method: 'tools/call',
      params: { name: 'mel_companion_propose',
        arguments: { computer_id: 'pc-1', action: 'windows.input.click',
          payload: { x: -1, y: 240 } } } })
  });
  const res = await handleAuthenticatedCompanionMcp(click, env,
    async () => ({ authenticated: true, owner: true,
      scopes: ['companion:status', 'companion:control'] }),
    async () => { called = true; });
  assert.equal(res.status, 400);
  assert.equal(called, false);
});


test('canonical Worker MCP mount is explicit opt-in and delegates to OAuth dispatcher', () => {
  const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const gate = source.indexOf('env?.COMPANION_MCP_HTTP_ENABLED === "true"');
  const dispatch = source.indexOf('return dispatchCompanionMcpWithSignedProposals(request, env);');
  const genericAuth = source.indexOf('const authPolicyResponse = enforceHttpAuthPolicy(request, env);', gate);
  assert.ok(gate > 0 && dispatch > gate && genericAuth > dispatch);
  assert.match(source.slice(gate, dispatch), /url\.origin === resource\.origin/);
  assert.match(source.slice(gate, dispatch), /resource\?\.protocol === "https:"/);
  assert.match(source.slice(gate, dispatch), /path === resource\.pathname/);
});

test('preview owner can read status but cannot submit a proposal even with control scope', async () => {
  const preview = { ...env, COMPANION_MCP_DESKTOP_ENABLED: 'false' };
  const owner = async () => ({ authenticated: true, owner: true, scopes: ['companion:status', 'companion:control'] });
  const propose = async () => assert.fail('preview must never queue Windows input');
  const status = await handleAuthenticatedCompanionMcp(request(), preview, owner, propose);
  assert.equal(status.status, 200);
  const input = new Request('https://mel.test/mcp', {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 2, method: 'tools/call',
      params: { name: 'mel_companion_propose', arguments: {
        computer_id: 'pc-1', action: 'windows.input.click', payload: { x: 320, y: 240 }
      } } })
  });
  const forbidden = await handleAuthenticatedCompanionMcp(input, preview, owner, propose);
  assert.equal(forbidden.status, 400);
  assert.equal((await forbidden.json()).error.message, "Unknown tool");
});
