import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { handleAuthenticatedCompanionMcp } from '../src/devices/companion-mcp-integration.js';

const request = (method = 'tools/list', params = undefined) => new Request('https://mel.test/mcp', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ jsonrpc: '2.0', id: 1, method, ...(params === undefined ? {} : { params }) })
});
const env = { MCP_RESOURCE_URL: 'https://mel.test/mcp', MCP_OAUTH_OWNER_SUB: 'github%3A325292704' };
const callbacks = {
  observe: async () => ({ computer_id: 'pc-1', snapshot: {}, image_base64: 'aGVsbG8=', image_mime_type: 'image/png' }),
  act: async () => ({ request_id: 'b'.repeat(32), status: 'pending_native_confirmation', idempotent_replay: false }),
  awaitProposal: async () => ({ status: 'REPORTED_COMPLETED', visually_verified: false }),
  halt: async () => ({ halted: true, rearm: 'LOCAL_PC_ONLY' })
};
const owner = scopes => async () => ({ authenticated: true, owner: true, scopes });

test('MCP integration refuses to run without OAuth configuration', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env);
  assert.equal(response.status, 401);
});

test('MCP integration refuses invalid OAuth identities', async () => {
  for (const identity of [null, {}, { authenticated: true },
    { owner: true }, { authenticated: false, owner: true }]) {
    const response = await handleAuthenticatedCompanionMcp(request(), env, async () => identity);
    assert.equal(response.status, 401);
  }
});

test('MCP integration fails closed when OAuth verifier throws', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env, async () => { throw new Error('SECRET'); });
  assert.equal(response.status, 401);
  assert.ok(!(await response.text()).includes('SECRET'));
});

test('authenticated status-only owner receives no desktop-control tools', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env, owner(['companion:status']), callbacks);
  assert.equal(response.status, 200);
  assert.deepEqual((await response.json()).result.tools, []);
});

test('four tools are exposed only with the separately verified companion:control scope', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env,
    owner(['companion:status', 'companion:control']), callbacks);
  assert.equal(response.status, 200);
  const names = (await response.json()).result.tools.map(tool => tool.name);
  assert.deepEqual(names, ['mel_observe', 'mel_act', 'mel_await', 'mel_halt']);
});

test('authorized MCP dispatches an observe request to the existing Companion bridge', async () => {
  let observed = false;
  const res = await handleAuthenticatedCompanionMcp(
    request('tools/call', { name: 'mel_observe', arguments: { computer_id: 'pc-1' } }),
    env, owner(['companion:status', 'companion:control']),
    { ...callbacks, observe: async args => { observed = args.computer_id === 'pc-1'; return callbacks.observe(); } }
  );
  assert.equal(res.status, 200);
  assert.equal(observed, true);
  const body = await res.json();
  assert.equal(body.result.content[1].type, 'image');
});

test('authorized MCP dispatches act through the signed-proposal adapter without claiming execution', async () => {
  let submitted = null;
  const res = await handleAuthenticatedCompanionMcp(
    request('tools/call', { name: 'mel_act', arguments: {
      computer_id: 'pc-1', idempotency_key: 'mcp-task-2026-001',
      action: 'windows.input.click', payload: { x: 320, y: 240 }
    } }),
    env, owner(['companion:status', 'companion:control']),
    { ...callbacks, act: async args => { submitted = args; return callbacks.act(); } }
  );
  assert.equal(res.status, 200);
  assert.equal(submitted.idempotency_key, 'mcp-task-2026-001');
  const value = JSON.parse((await res.json()).result.content[0].text);
  assert.equal(value.executed, false);
  assert.equal(value.visually_verified, false);
});

test('OAuth resource discovery challenge is returned for unauthenticated callers', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), env,
    async () => ({ authenticated: false, owner: false }));
  assert.equal(response.status, 401);
  assert.equal(response.headers.get('www-authenticate'),
    'Bearer resource_metadata="https://mel.test/.well-known/oauth-protected-resource/mcp"');
});

test('MCP refuses an unauthenticated request if the resource URL is absent', async () => {
  const response = await handleAuthenticatedCompanionMcp(request(), {},
    async () => ({ authenticated: false, owner: false }));
  assert.equal(response.status, 503);
});

test('canonical Worker MCP mount stays explicit opt-in and delegates to OAuth dispatcher', () => {
  const source = readFileSync(new URL('../src/index.js', import.meta.url), 'utf8');
  const gate = source.indexOf('env?.COMPANION_MCP_HTTP_ENABLED === "true"');
  const dispatch = source.indexOf('return dispatchCompanionMcpWithSignedProposals(request, env);');
  const genericAuth = source.indexOf('const authPolicyResponse = enforceHttpAuthPolicy(request, env);', gate);
  assert.ok(gate > 0 && dispatch > gate && genericAuth > dispatch);
});


test('read-only preview may expose status but never desktop tools even with owner control scope', async () => {
  const preview = { ...env, COMPANION_MCP_DESKTOP_ENABLED: 'false' };
  const response = await handleAuthenticatedCompanionMcp(
    request('tools/list'), preview,
    owner(['companion:status', 'companion:control']), callbacks
  );
  assert.equal(response.status, 200);
  const names = (await response.json()).result.tools.map(tool => tool.name);
  assert.ok(names.includes('mel_status'));
  for (const name of ['mel_observe','mel_act','mel_await','mel_halt']) assert.ok(!names.includes(name));

  let called = false;
  const action = await handleAuthenticatedCompanionMcp(
    request('tools/call', { name: 'mel_act', arguments: {
      computer_id: 'pc-1', action: 'windows.input.click', payload: { x: 320, y: 240 }
    } }),
    preview, owner(['companion:status', 'companion:control']),
    { ...callbacks, act: async () => { called = true; } }
  );
  assert.equal(action.status, 400);
  assert.equal(called, false);
});
