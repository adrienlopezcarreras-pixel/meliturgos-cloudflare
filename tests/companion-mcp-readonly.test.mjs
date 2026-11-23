import test from 'node:test';
import assert from 'node:assert/strict';
import { handleCompanionMcp } from '../src/devices/companion-mcp-readonly.js';

const endpoint = 'https://mel.test/mcp';
const call = (method, id = 1, params = undefined, options = {}) =>
  new Request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json', ...(options.headers || {}) },
    body: JSON.stringify({ jsonrpc: '2.0', id, method, ...(params === undefined ? {} : { params }) })
  });
const deps = {
  authorizedOwner: true,
  readStatus: async () => ({
    devices: [{
      name: 'Windows', online: true, halted: false, last_seen_at: 12345,
      token: 'SECRET', metadata: { credentials: 'SECRET' }
    }],
    commands: [{ action: 'keyboard.type', text: 'private' }]
  })
};

test('MCP denies unauthenticated initialization and discovery', async () => {
  const response = await handleCompanionMcp(call('initialize'), { ...deps, authorizedOwner: false });
  assert.equal(response.status, 401);
  const tools = await handleCompanionMcp(call('tools/list'), { ...deps, authorizedOwner: false });
  assert.equal(tools.status, 401);
});

test('MCP initializes and advertises only read-only status', async () => {
  const init = await handleCompanionMcp(call('initialize'), deps);
  assert.equal((await init.json()).result.serverInfo.name, 'mel-companion-readonly');
  const list = await handleCompanionMcp(call('tools/list'), deps);
  const names = (await list.json()).result.tools.map(tool => tool.name);
  assert.deepEqual(names, ['mel_companion_status']);
});

test('MCP status excludes tokens, metadata and command history', async () => {
  const response = await handleCompanionMcp(call('tools/call', 4, {
    name: 'mel_companion_status', arguments: {}
  }), deps);
  assert.equal(response.status, 200);
  const body = await response.json();
  const status = JSON.parse(body.result.content[0].text);
  assert.deepEqual(status.devices, [{
    name: 'Windows', online: true, halted: false, last_seen_at: 12345
  }]);
  assert.ok(!JSON.stringify(body).includes('SECRET'));
  assert.ok(!JSON.stringify(body).includes('private'));
});

test('MCP refuses write tools, arbitrary arguments and unsupported methods', async () => {
  const click = await handleCompanionMcp(call('tools/call', 2, {
    name: 'windows.input.click', arguments: { x: 10, y: 10 }
  }), deps);
  assert.equal(click.status, 400);
  assert.equal((await click.json()).error.code, -32602);
  const badArgs = await handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_companion_status', arguments: { computer_id: 'other' }
  }), deps);
  assert.equal(badArgs.status, 400);
  const unknown = await handleCompanionMcp(call('resources/list'), deps);
  assert.equal(unknown.status, 404);
});

test('MCP fails closed on status error', async () => {
  const response = await handleCompanionMcp(call('tools/call', 1, {
    name: 'mel_companion_status', arguments: {}
  }), { authorizedOwner: true, readStatus: async () => { throw new Error('private error'); } });
  const body = await response.json();
  assert.equal(body.result.isError, true);
  assert.ok(!JSON.stringify(body).includes('private error'));
});

test('MCP rejects non-JSON, malformed requests and unsupported methods', async () => {
  const get = await handleCompanionMcp(new Request(endpoint), deps);
  assert.equal(get.status, 405);
  const wrongType = await handleCompanionMcp(new Request(endpoint, {
    method: 'POST', body: '{}', headers: { 'content-type': 'text/plain' }
  }), deps);
  assert.equal(wrongType.status, 415);
  const malformed = await handleCompanionMcp(new Request(endpoint, {
    method: 'POST', body: '{', headers: { 'content-type': 'application/json' }
  }), deps);
  assert.equal((await malformed.json()).error.code, -32700);
  const notification = await handleCompanionMcp(new Request(endpoint, {
    method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', method: 'notifications/initialized' }),
    headers: { 'content-type': 'application/json' }
  }), deps);
  assert.equal(notification.status, 202);
});

test('MCP rejects untrusted browser origins', async () => {
  const rejected = await handleCompanionMcp(call('tools/list', 1, undefined, {
    headers: { origin: 'https://untrusted.example' }
  }), { ...deps, expectedOrigin: 'https://chatgpt.com' });
  assert.equal(rejected.status, 403);
  const accepted = await handleCompanionMcp(call('tools/list', 1, undefined, {
    headers: { origin: 'https://chatgpt.com' }
  }), { ...deps, expectedOrigin: 'https://chatgpt.com' });
  assert.equal(accepted.status, 200);
});

test('MCP rejects invalid request IDs', async () => {
  const response = await handleCompanionMcp(new Request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: { nested: 'bad' }, method: 'ping' })
  }), deps);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, -32600);
});

test('MCP refuses misleading JSON content types', async () => {
  const response = await handleCompanionMcp(new Request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json-malicious' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping' })
  }), deps);
  assert.equal(response.status, 415);
});

test('MCP rejects primitive JSON-RPC bodies without throwing', async () => {
  for (const body of ['1', '"hello"', 'true']) {
    const response = await handleCompanionMcp(new Request(endpoint, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body
    }), deps);
    assert.equal(response.status, 400);
    assert.equal((await response.json()).error.code, -32600);
  }
});

test('MCP refuses unknown notifications without a request id', async () => {
  const response = await handleCompanionMcp(new Request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', method: 'tools/call',
      params: { name: 'mel_companion_status' } })
  }), deps);
  assert.equal(response.status, 400);
  assert.equal((await response.json()).error.code, -32600);
});

test('MCP rejects oversized JSON-RPC bodies without executing tools', async () => {
  const response = await handleCompanionMcp(new Request(endpoint, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping',
      padding: 'x'.repeat(17 * 1024) })
  }), deps);
  assert.equal(response.status, 413);
  assert.equal((await response.json()).error, 'REQUEST_TOO_LARGE');
});

test('control proposal is invisible without explicit separate authorization', async () => {
  const denied = await handleCompanionMcp(call('tools/call', 20, {
    name: 'mel_companion_propose', arguments: {
      computer_id: 'pc-1', action: 'windows.input.click', payload: { x: 10, y: 20 }
    }
  }), { ...deps, propose: async () => { throw new Error('MUST_NOT_RUN'); } });
  assert.equal(denied.status, 400);
  const list = await handleCompanionMcp(call('tools/list'), { ...deps, propose: async () => ({}) });
  assert.deepEqual((await list.json()).result.tools.map(t => t.name), ['mel_companion_status']);
});

test('control tool validates arguments and only returns pending native confirmation', async () => {
  const requests = [];
  const controlled = { ...deps, controlAuthorized: true,
    propose: async args => { requests.push(args); return {
      request_id: 'a'.repeat(32), status: 'pending_native_confirmation'
    }; }
  };
  const list = await handleCompanionMcp(call('tools/list'), controlled);
  assert.deepEqual((await list.json()).result.tools.map(t => t.name),
    ['mel_companion_status', 'mel_companion_propose']);
  for (const payload of [{ x: -1, y: 20 }, { x: 1.5, y: 20 }, { x: 10, y: 20, extra: true }]) {
    const bad = await handleCompanionMcp(call('tools/call', 21, {
      name: 'mel_companion_propose',
      arguments: { computer_id: 'pc-1', action: 'windows.input.click', payload }
    }), controlled);
    assert.equal(bad.status, 400);
  }
  assert.equal(requests.length, 0);
  const ok = await handleCompanionMcp(call('tools/call', 22, {
    name: 'mel_companion_propose',
    arguments: { computer_id: 'pc-1', action: 'windows.input.click', payload: { x: 10, y: 20 } }
  }), controlled);
  assert.equal(ok.status, 200);
  assert.equal(requests.length, 1);
  const data = JSON.parse((await ok.json()).result.content[0].text);
  assert.deepEqual(data, {
    request_id: 'a'.repeat(32), status: 'pending_native_confirmation',
    executed: false, verified: false
  });
});

test('control tool fails closed and does not leak backend errors or unverified success', async () => {
  const args = { computer_id: 'pc-1', action: 'windows.input.key', payload: { key: 'ENTER' } };
  for (const propose of [async () => { throw new Error('PRIVATE_TOKEN'); },
    async () => ({ request_id: 'a'.repeat(32), status: 'executed' })]) {
    const res = await handleCompanionMcp(call('tools/call', 23, {
      name: 'mel_companion_propose', arguments: args
    }), { ...deps, controlAuthorized: true, propose });
    const body = await res.json();
    assert.equal(body.result.isError, true);
    assert.ok(!JSON.stringify(body).includes('PRIVATE_TOKEN'));
  }
});
