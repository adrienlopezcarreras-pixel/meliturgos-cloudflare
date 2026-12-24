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
const args = {
  authorizedOwner: true,
  controlAuthorized: true,
  observe: async () => ({
    computer_id: 'pc-1', windows_session_id: 1, command_id: 'capture-1',
    snapshot: { window_title: 'Test', elements: [] },
    image_base64: 'aGVsbG8=', image_mime_type: 'image/png'
  }),
  act: async input => ({
    request_id: 'a'.repeat(32), status: 'QUEUED',
    idempotent_replay: false, received: input
  }),
  awaitProposal: async () => ({
    computer_id: 'pc-1', request_id: 'a'.repeat(32), status: 'REPORTED_COMPLETED',
    device_reported: 'completed', visually_verified: false,
    next_step: 'Call mel_observe to verify the visible result.'
  }),
  halt: async () => ({ computer_id: 'pc-1', halted: true, rearm: 'LOCAL_PC_ONLY' })
};

test('MCP requires verified owner authentication for every method', async () => {
  for (const method of ['initialize', 'tools/list', 'ping']) {
    const response = await handleCompanionMcp(call(method), { ...args, authorizedOwner: false });
    assert.equal(response.status, 401);
  }
});

test('MCP advertises exactly four tools only with the explicit control scope', async () => {
  const res = await handleCompanionMcp(call('tools/list'), args);
  const names = (await res.json()).result.tools.map(tool => tool.name);
  assert.deepEqual(names, ['mel_observe', 'mel_act', 'mel_await', 'mel_halt']);
  const statusOnly = await handleCompanionMcp(call('tools/list'), { ...args, controlAuthorized: false });
  assert.deepEqual((await statusOnly.json()).result.tools, []);
});

test('tool allowlist restricts both discovery and direct calls independently', async () => {
  const dependencies = {
    ...args,
    readStatus: async () => ({ devices: [] }),
    powerShellAuthorized: true,
    powerShellExec: async () => ({ ok: true }),
    powerShellWait: async () => ({ ok: true })
  };
  const names = ['mel_companion_status', 'mel_observe', 'mel_act', 'mel_await', 'mel_halt',
    'mel_companion_powershell_exec', 'mel_companion_powershell_wait'];
  for (const name of names) {
    const restricted = { ...dependencies, allowedToolNames: [name] };
    const listed = await handleCompanionMcp(call('tools/list'), restricted);
    assert.deepEqual((await listed.json()).result.tools.map(tool => tool.name), [name]);
    for (const denied of names.filter(candidate => candidate !== name)) {
      const response = await handleCompanionMcp(call('tools/call', 1, {
        name: denied, arguments: {}
      }), restricted);
      assert.equal(response.status, 403, `${name} must not permit ${denied}`);
    }
  }
  for (const invalid of [null, 'mel_observe', {}]) {
    const listed = await handleCompanionMcp(call('tools/list'), { ...dependencies, allowedToolNames: invalid });
    assert.deepEqual((await listed.json()).result.tools, []);
    assert.equal((await handleCompanionMcp(call('tools/call', 1, {
      name: 'mel_observe', arguments: { computer_id: 'pc-1' }
    }), { ...dependencies, allowedToolNames: invalid })).status, 403);
  }
  let submissions = 0;
  const actionOnly = { ...dependencies, allowedToolNames: ['mel_act'],
    act: async input => { submissions++; return args.act(input); } };
  const action = { computer_id: 'pc-1', idempotency_key: 'test-action-001',
    action: 'windows.input.key', payload: { key: 'ENTER' } };
  const denied = await handleCompanionMcp(call('tools/call', 1, {
    name: 'mel_act', arguments: { ...action, observe_after: true }
  }), actionOnly);
  assert.equal(denied.status, 403);
  assert.equal(submissions, 0);
  const allowed = await handleCompanionMcp(call('tools/call', 1, {
    name: 'mel_act', arguments: action
  }), actionOnly);
  assert.equal(allowed.status, 200);
  assert.equal(submissions, 1);
  const awaitOnly = { ...dependencies, allowedToolNames: ['mel_await'] };
  const awaitWithObservation = await handleCompanionMcp(call('tools/call', 1, {
    name: 'mel_await', arguments: {
      computer_id: 'pc-1', request_id: 'a'.repeat(32), observe_after: true
    }
  }), awaitOnly);
  assert.equal(awaitWithObservation.status, 403);
  const execOnly = { ...dependencies, allowedToolNames: ['mel_companion_powershell_exec'] };
  const exec = await handleCompanionMcp(call('tools/call', 1, {
    name: 'mel_companion_powershell_exec', arguments: {
      computer_id: 'pc-1', idempotency_key: 'test-command-001', command: 'Write-Output test'
    }
  }), execOnly);
  assert.equal(exec.status, 200);
  assert.equal((await exec.json()).result.isError, undefined);
  const noControl = await handleCompanionMcp(call('tools/call', 1, {
    name: 'mel_act', arguments: action
  }), { ...actionOnly, controlAuthorized: false });
  assert.equal(noControl.status, 403);
});

test('initialize identifies the protected MEL Companion control server', async () => {
  const response = await handleCompanionMcp(call('initialize'), args);
  const body = await response.json();
  assert.equal(body.result.serverInfo.name, 'mel-companion-control');
  assert.equal(body.result.protocolVersion, '2025-03-26');
});

test('mel_observe returns UIA metadata and a separate MCP image content block', async () => {
  const res = await handleCompanionMcp(call('tools/call', 2, {
    name: 'mel_observe', arguments: { computer_id: 'pc-1' }
  }), args);
  const body = await res.json();
  assert.equal(body.result.content[0].type, 'text');
  assert.equal(JSON.parse(body.result.content[0].text).snapshot.window_title, 'Test');
  assert.deepEqual(body.result.content[1], { type: 'image', data: 'aGVsbG8=', mimeType: 'image/png' });
  assert.ok(!body.result.content[0].text.includes('aGVsbG8='));
});

test('mel_observe can return UI metadata without an image', async () => {
  const response = await handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_observe', arguments: { computer_id: 'pc-1', include_screenshot: false }
  }), { ...args, observe: async options => {
    assert.equal(options.include_screenshot, false);
    return { snapshot: { window_title: 'Downloads' } };
  } });
  const { content } = (await response.json()).result;
  assert.deepEqual(content.map(block => block.type), ['text']);
  assert.equal(JSON.parse(content[0].text).snapshot.window_title, 'Downloads');
});

test('mel_observe bounds native event waits to text-only observations', async () => {
  const observe = arguments_ => handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_observe', arguments: arguments_
  }), args);
  assert.equal((await observe({ include_screenshot: false, wait_for_ui_change_ms: 1500 })).status, 200);
  assert.equal((await observe({ include_screenshot: false, wait_for_ui_change_ms: 1501 })).status, 400);
  assert.equal((await observe({ wait_for_ui_change_ms: 500 })).status, 400);
});

test('mel_act rejects unexpected actions and unsafe arguments before calling Companion', async () => {
  let count = 0;
  const controlled = { ...args, act: async value => { count++; return args.act(value); } };
  const invalid = [
    { computer_id: 'pc-1', idempotency_key: 'request-key-1', action: 'system.exec', payload: { command: 'whoami' } },
    { computer_id: 'pc-1', idempotency_key: 'request-key-1', action: 'windows.input.click', payload: { x: -16385, y: 20 } },
    { computer_id: 'pc-1', idempotency_key: 'request-key-1', action: 'windows.input.key', payload: { key: 'CTRL+ALT+DELETE' } },
    { computer_id: 'pc-1', idempotency_key: 'short', action: 'windows.input.click', payload: { x: 1, y: 2 } }
  ];
  for (const input of invalid) {
    const res = await handleCompanionMcp(call('tools/call', 3, { name: 'mel_act', arguments: input }), controlled);
    assert.equal(res.status, 400);
  }
  assert.equal(count, 0);
});

test('mel_act accepts bounded Unicode text entry and rejects oversized or control-laden text', async () => {
  const valid = await handleCompanionMcp(call('tools/call', 31, {
    name: 'mel_act',
    arguments: {
      computer_id: 'pc-1',
      idempotency_key: 'typed-text-task-01',
      action: 'windows.input.type',
      payload: { text: 'Bonjour, Jérusalem !\nVérité interdite — 2026' }
    }
  }), args);
  assert.equal(valid.status, 200);
  const value = JSON.parse((await valid.json()).result.content[0].text);
  assert.equal(value.executed, null);
  const invalidTexts = ['x'.repeat(4001), 'bad' + String.fromCharCode(0) + 'text', 'bad' + String.fromCharCode(7) + 'text'];
  for (const text of invalidTexts) {
    const response = await handleCompanionMcp(call('tools/call', 32, {
      name: 'mel_act',
      arguments: {
        computer_id: 'pc-1',
        idempotency_key: 'typed-text-task-02',
        action: 'windows.input.type',
        payload: { text }
      }
    }), args);
    assert.equal(response.status, 400);
  }
});

test('mel_act queues approved app identifiers for native confirmation', async () => {
  const input = { computer_id: 'pc-1', idempotency_key: 'open-app-001', action: 'windows.app.open' };
  async function request(payload) {
    return handleCompanionMcp(call('tools/call', 33, {
      name: 'mel_act', arguments: { ...input, payload }
    }), args);
  }
  for (const app of ['notepad', 'calculator', 'explorer', 'msedge', 'chrome', 'firefox', 'Microsoft Word', 'VLC media player']) {
    const response = await request({ app });
    assert.equal(response.status, 200);
    const value = JSON.parse((await response.json()).result.content[0].text);
    assert.equal(value.status, 'QUEUED');
    assert.equal(value.executed, null);
  }
  assert.equal((await request({ app: ' ' })).status, 400);
  assert.equal((await request({ app: 'notepad', arguments: ['file.txt'] })).status, 400);
});

test('mel_act queues explicit editing shortcuts for native confirmation', async () => {
  for (const key of ['SHIFT+TAB', 'F10', 'CTRL+A', 'CTRL+C', 'CTRL+V', 'CTRL+F', 'CTRL+S', 'CTRL+E']) {
    const response = await handleCompanionMcp(call('tools/call', 34, {
      name: 'mel_act', arguments: {
        computer_id: 'pc-1', idempotency_key: 'shortcut-001',
        action: 'windows.input.key', payload: { key }
      }
    }), args);
    assert.equal(response.status, 200);
    assert.equal(JSON.parse((await response.json()).result.content[0].text).status, 'QUEUED');
  }
});

test('mel_act reports queueing with confirmation and execution still unknown', async () => {
  const input = { computer_id: 'pc-1', idempotency_key: 'task-20261123-001',
    action: 'windows.input.click', payload: { x: 320, y: 240 } };
  const res = await handleCompanionMcp(call('tools/call', 4, { name: 'mel_act', arguments: input }), args);
  const value = JSON.parse((await res.json()).result.content[0].text);
  assert.equal(value.status, 'QUEUED');
  assert.equal(value.executed, null);
  assert.equal(value.visually_verified, false);
  assert.equal(value.idempotent_replay, false);
});

test('mel_act accepts a signed double-click at one bounded screen position', async () => {
  const input = { computer_id: 'pc-1', idempotency_key: 'double-click-001',
    action: 'windows.input.double_click', payload: { x: 320, y: 240 } };
  const result = await handleCompanionMcp(call('tools/call', 4, { name: 'mel_act', arguments: input }), args);
  assert.equal(result.status, 200);
  assert.equal(JSON.parse((await result.json()).result.content[0].text).executed, null);
  const invalid = { ...input, payload: { x: -16385, y: 240 } };
  assert.equal((await handleCompanionMcp(call('tools/call', 4, {
    name: 'mel_act', arguments: invalid
  }), args)).status, 400);
});

test('mel_act accepts nonzero bounded wheel steps at an explicit target', async () => {
  const input = { computer_id: 'pc-1', idempotency_key: 'scroll-001',
    action: 'windows.input.scroll', payload: { x: 320, y: 240, notches: -4 } };
  const invoke = arguments_ => handleCompanionMcp(call('tools/call', 4, {
    name: 'mel_act', arguments: arguments_
  }), args);
  assert.equal((await invoke(input)).status, 200);
  for (const notches of [0, 13, -13, 1.5, '2', undefined]) {
    assert.equal((await invoke({ ...input, payload: { ...input.payload, notches } })).status, 400);
  }
});

test('mel_act can return a receipt in one call and preserves the queued ID on lookup failure', async () => {
  const input = { computer_id: 'pc-1', idempotency_key: 'wait-act-001',
    action: 'windows.input.key', payload: { key: 'ENTER' }, wait_ms: 6000 };
  const invoke = dependencies => handleCompanionMcp(call('tools/call', 4, {
    name: 'mel_act', arguments: input
  }), dependencies);
  const response = await invoke({ ...args, awaitProposal: async ({ computer_id, request_id, wait_ms }) => {
    assert.equal(computer_id, input.computer_id);
    assert.equal(wait_ms, input.wait_ms);
    return { computer_id, request_id, pending: false, status: 'REPORTED_COMPLETED',
      device_reported: 'completed', visually_verified: false };
  } });
  const completed = JSON.parse((await response.json()).result.content[0].text);
  assert.equal(completed.status, 'REPORTED_COMPLETED');
  assert.equal(completed.visually_verified, false);
  const fallback = await invoke({ ...args, awaitProposal: async () => { throw new Error('unavailable'); } });
  const queued = JSON.parse((await fallback.json()).result.content[0].text);
  assert.equal(queued.request_id, completed.request_id);
  assert.equal(queued.status, 'QUEUED');
  assert.equal(queued.executed, null);
});

test('mel_act observes the same device only after a completed action', async () => {
  const input = { computer_id: 'pc-1', idempotency_key: 'observe-act-001',
    action: 'windows.input.key', payload: { key: 'ENTER' }, observe_after: true, wait_for_ui_change_ms: 1250 };
  let observed = 0;
  for (const status of ['blocked', 'completed']) {
    const response = await handleCompanionMcp(call('tools/call', 4, {
      name: 'mel_act', arguments: input
    }), { ...args,
      awaitProposal: async ({ computer_id, request_id }) => ({ computer_id, request_id, pending: false,
        status: 'REPORTED_' + status.toUpperCase(), device_reported: status, visually_verified: false }),
      observe: async options => {
        observed++;
        assert.equal(options.computer_id, 'pc-1');
        assert.equal(options.include_screenshot, false);
        assert.equal(options.wait_for_ui_change_ms, 1250);
        return { computer_id: 'pc-1', snapshot: { window_title: 'Downloads' } };
      }
    });
    const outcome = JSON.parse((await response.json()).result.content[0].text);
    assert.equal(outcome.observation?.snapshot.window_title, status === 'completed' ? 'Downloads' : undefined);
    assert.equal(outcome.visually_verified, false);
    assert.ok(outcome.timing_ms.enqueue_ms >= 0);
    assert.ok(outcome.timing_ms.receipt_ms >= 0);
    assert.equal(Object.hasOwn(outcome.timing_ms, 'observation_ms'), status === 'completed');
  }
  assert.equal(observed, 1);
});

test('mel_await explicitly distinguishes device receipt from visual verification', async () => {
  const res = await handleCompanionMcp(call('tools/call', 5, {
    name: 'mel_await', arguments: { computer_id: 'pc-1', request_id: 'a'.repeat(32), wait_ms: 1000 }
  }), args);
  const value = JSON.parse((await res.json()).result.content[0].text);
  assert.equal(value.device_reported, 'completed');
  assert.equal(value.visually_verified, false);
  assert.match(value.next_step, /mel_observe/);
});

test('mel_halt exposes local-only rearm', async () => {
  const res = await handleCompanionMcp(call('tools/call', 6, {
    name: 'mel_halt', arguments: { computer_id: 'pc-1' }
  }), args);
  const value = JSON.parse((await res.json()).result.content[0].text);
  assert.equal(value.halted, true);
  assert.equal(value.rearm, 'LOCAL_PC_ONLY');
});

test('tools are unavailable without companion:control, even for an authenticated owner', async () => {
  const res = await handleCompanionMcp(call('tools/call', 7, {
    name: 'mel_halt', arguments: { computer_id: 'pc-1' }
  }), { ...args, controlAuthorized: false });
  assert.equal(res.status, 403);
});

test('MCP rejects untrusted origins and over-sized or malformed bodies', async () => {
  const origin = await handleCompanionMcp(call('tools/list', 1, undefined, {
    headers: { origin: 'https://untrusted.example' }
  }), { ...args, expectedOrigin: 'https://chatgpt.com' });
  assert.equal(origin.status, 403);
  const oversized = await handleCompanionMcp(new Request(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'ping', padding: 'x'.repeat(17 * 1024) })
  }), args);
  assert.equal(oversized.status, 413);
  const malformed = await handleCompanionMcp(new Request(endpoint, {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: '{'
  }), args);
  assert.equal((await malformed.json()).error.code, -32700);
  const get = await handleCompanionMcp(new Request(endpoint), args);
  assert.equal(get.status, 405);
});

test('MCP action publishes required routing fields in a single object schema', async () => {
  const listed = await handleCompanionMcp(call('tools/list'), args);
  const tool = (await listed.json()).result.tools.find(tool => tool.name === 'mel_act');
  assert.deepEqual(tool.inputSchema.required, ['computer_id', 'idempotency_key', 'action', 'payload']);
  assert.equal(Object.hasOwn(tool.inputSchema, 'oneOf'), false);
  assert.equal(tool.inputSchema.properties.payload.properties.app.type, 'string');
});

test('mel_observe forwards exact accessible names only on text observations', async () => {
  const observe = arguments_ => handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_observe', arguments: arguments_
  }), { ...args, observe: async options => {
    assert.equal(options.element_name, 'Enregistrer sous');
    return { snapshot: { elements: [] } };
  } });
  assert.equal((await observe({ include_screenshot: false, element_name: 'Enregistrer sous' })).status, 200);
  assert.equal((await observe({ include_screenshot: true, element_name: 'Enregistrer sous' })).status, 400);
  assert.equal((await observe({ include_screenshot: false, element_name: '   ' })).status, 400);
  assert.equal((await observe({ include_screenshot: false, element_name: 'a'.repeat(121) })).status, 400);
});

test('foreground capture is an explicit screenshot option', async () => {
  const observe = arguments_ => handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_observe', arguments: arguments_
  }), { ...args, observe: async options => {
    assert.equal(options.screenshot_scope, 'foreground');
    return { snapshot: {}, image_base64: 'AA==', image_mime_type: 'image/png' };
  } });
  assert.equal((await observe({ screenshot_scope: 'foreground' })).status, 200);
  assert.equal((await observe({ include_screenshot: false, screenshot_scope: 'foreground' })).status, 400);
  assert.equal((await observe({ screenshot_scope: 'unknown' })).status, 400);
});

test('Express uses an explicit text-only request without a tree filter or event wait', async () => {
  const observe = arguments_ => handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_observe', arguments: arguments_
  }), { ...args, observe: async options => {
    assert.equal(options.observation_surface, 'express');
    return { snapshot: { elements: [] }, observation_surface: 'express' };
  } });
  const options = { observation_surface: 'express', include_screenshot: false };
  assert.equal((await observe(options)).status, 200);
  assert.equal((await observe({ ...options, include_screenshot: true })).status, 400);
  assert.equal((await observe({ ...options, element_name: 'Save' })).status, 400);
  assert.equal((await observe({ ...options, wait_for_ui_change_ms: 50 })).status, 400);
});

test('monitor layout is explicitly requested without screenshots or UI Automation filters', async () => {
  const observe = arguments_ => handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_observe', arguments: arguments_
  }), { ...args, observe: async options => {
    assert.equal(options.observation_surface, 'monitors');
    return { snapshot: { monitors: [{ x: -1920, y: 0, width: 1920, height: 1080, primary: false }] } };
  } });
  const options = { observation_surface: 'monitors', include_screenshot: false };
  assert.equal((await observe(options)).status, 200);
  assert.equal((await observe({ ...options, include_screenshot: true })).status, 400);
  assert.equal((await observe({ ...options, element_name: 'Save' })).status, 400);
  assert.equal((await observe({ ...options, wait_for_ui_change_ms: 50 })).status, 400);
});

test('desktop icons can be inspected by name without a capture or an event wait', async () => {
  const observe = arguments_ => handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_observe', arguments: arguments_
  }), { ...args, observe: async options => {
    assert.equal(options.observation_surface, 'desktop');
    assert.equal(options.element_name, 'Corbeille');
    return { observation_surface: 'desktop', snapshot: { elements: [] } };
  } });
  const options = { observation_surface: 'desktop', include_screenshot: false, element_name: 'Corbeille' };
  assert.equal((await observe(options)).status, 200);
  assert.equal((await observe({ ...options, include_screenshot: true })).status, 400);
  assert.equal((await observe({ ...options, wait_for_ui_change_ms: 50 })).status, 400);
});

test('Start menu observation is an explicit text-only request', async () => {
  const observe = arguments_ => handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_observe', arguments: arguments_
  }), { ...args, observe: async options => {
    assert.equal(options.observation_surface, 'start_menu');
    return { observation_surface: 'start_menu', snapshot: { elements: [] } };
  } });
  const options = { observation_surface: 'start_menu', include_screenshot: false };
  assert.equal((await observe(options)).status, 200);
  assert.equal((await observe({ ...options, include_screenshot: true })).status, 400);
  assert.equal((await observe({ ...options, wait_for_ui_change_ms: 50 })).status, 400);
});

test('Express may wait for the next event only with a valid resume cursor', async () => {
  const cursor = { epoch: 'a'.repeat(32), sequence: 4 };
  const observe = arguments_ => handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_observe', arguments: arguments_
  }), { ...args, observe: async options => {
    assert.deepEqual(options.event_cursor, cursor);
    assert.equal(options.wait_for_ui_change_ms, 1500);
    return { observation_surface: 'express' };
  } });
  const options = { observation_surface: 'express', include_screenshot: false, wait_for_ui_change_ms: 1500 };
  assert.equal((await observe(options)).status, 400);
  assert.equal((await observe({ ...options, event_cursor: cursor })).status, 200);
  assert.equal((await observe({ ...options, event_cursor: cursor, wait_for_ui_change_ms: 1501 })).status, 400);
});

test('a signed pointer action can target a monitor left of the primary display', async () => {
  const input = {
    computer_id: 'pc-1', idempotency_key: 'multi-screen-1',
    action: 'windows.input.click', payload: { x: -1024, y: 200 }
  };
  const response = await handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_act', arguments: input
  }), { ...args, propose: async options => {
    assert.deepEqual(options.payload, input.payload);
    return { status: 'QUEUED', request_id: 'a'.repeat(32) };
  } });
  assert.equal(response.status, 200);
});

test('Express streams bounded batches with resume cursors and the original RPC response', async () => {
  const epoch = 'a'.repeat(32);
  const requested = [];
  const params = {
    name: 'mel_observe', _meta: { progressToken: 'express-1' },
    arguments: { computer_id: 'pc-1', observation_surface: 'express', include_screenshot: false, event_stream_batches: 2 }
  };
  const deps = { ...args, observe: async options => {
    requested.push(options);
    const sequence = requested.length;
    return { computer_id: 'pc-1', snapshot: { window_title: 'private' },
      event_history: { status: 'continuous', cursor: { epoch, sequence }, events: [{ sequence, kind: 'focus' }] } };
  } };
  assert.equal((await handleCompanionMcp(call('tools/call', 42, params), deps)).status, 400);
  const response = await handleCompanionMcp(call('tools/call', 42, params, {
    headers: { accept: 'application/json, text/event-stream' }
  }), deps);
  assert.equal(response.headers.get('content-type'), 'text/event-stream');
  const body = await response.text();
  assert.doesNotMatch(body, /private/);
  const messages = body.split('\n').filter(line => line.startsWith('data: ')).map(line => JSON.parse(line.slice(6)));
  assert.deepEqual(messages.slice(0, 2).map(message => [message.method, message.params.progress]), [
    ['notifications/progress', 1], ['notifications/progress', 2]
  ]);
  assert.equal(messages[2].id, 42);
  assert.deepEqual(JSON.parse(messages[2].result.content[0].text).cursor, { epoch, sequence: 2 });
  assert.equal(requested[0].event_cursor, undefined);
  assert.deepEqual(requested[1].event_cursor, { epoch, sequence: 1 });
  assert.equal(requested[1].wait_for_ui_change_ms, 1500);
});

test('cancelling the Express response aborts the current observation and prevents another', async () => {
  let start, stop;
  const started = new Promise(resolve => { start = resolve; });
  const stopped = new Promise(resolve => { stop = resolve; });
  let calls = 0;
  const response = await handleCompanionMcp(call('tools/call', 42, {
    name: 'mel_observe', _meta: { progressToken: 'cancel-1' },
    arguments: { computer_id: 'pc-1', observation_surface: 'express', include_screenshot: false, event_stream_batches: 2 }
  }, { headers: { accept: 'text/event-stream' } }), { ...args, observe: ({ signal }) => new Promise((resolve, reject) => {
    calls++;
    signal.addEventListener('abort', () => { stop(); reject(signal.reason); }, { once: true });
    start();
  }) });
  const reader = response.body.getReader();
  const read = reader.read();
  await started;
  await reader.cancel();
  await stopped;
  assert.equal((await read).done, true);
  assert.equal(calls, 1);
});

test('a heartbeat event read requires an explicit PC and the text-only Express surface', async () => {
  const observe = arguments_ => handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_observe', arguments: arguments_
  }), { ...args, observe: async options => {
    assert.equal(options.event_source, 'heartbeat');
    return { snapshot: {}, event_history: { status: 'unavailable' } };
  } });
  const options = { computer_id: 'pc-1', observation_surface: 'express', include_screenshot: false, event_source: 'heartbeat' };
  assert.equal((await observe(options)).status, 200);
  assert.equal((await observe({ ...options, computer_id: undefined })).status, 400);
  assert.equal((await observe({ ...options, include_screenshot: true })).status, 400);
  assert.equal((await observe({ ...options, event_stream_batches: 2 })).status, 400);
});

test('an authorized action without a receipt remains uncertain and should be inspected before retrying', async () => {
  const result = await handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_act', arguments: { computer_id: 'pc-1', idempotency_key: 'missing-receipt-1',
      action: 'windows.input.click', payload: { x: 10, y: 20 }, wait_ms: 500 }
  }), { ...args, awaitProposal: async () => ({
    computer_id: 'pc-1', request_id: 'a'.repeat(32), status: 'RECEIPT_MISSING', pending: false, device_reported: null,
    visually_verified: false, next_step: 'Vérifier le résultat visible avant toute relance.'
  }) });
  const outcome = JSON.parse((await result.json()).result.content[0].text);
  assert.equal(outcome.status, 'RECEIPT_MISSING');
  assert.equal(outcome.executed, null);
  assert.match(outcome.instruction, /avant toute relance/);
});

test('subsequent element pages require a foreground window and text-only observation', async () => {
  const options = { include_screenshot: false, element_page_offset: 150, element_page_window: '123' };
  const observe = arguments_ => handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_observe', arguments: arguments_
  }), { ...args, observe: async input => {
    assert.deepEqual(input, options);
    return { snapshot: {}, element_page: { offset: 150, window_handle: '123', next_offset: null } };
  } });
  assert.equal((await observe(options)).status, 200);
  assert.equal((await observe({ ...options, element_page_window: undefined })).status, 400);
  assert.equal((await observe({ ...options, include_screenshot: true })).status, 400);
});

test('native context-menu observation is read-only and allows exact name filtering', async () => {
  const options = { include_screenshot: false, observation_surface: 'context_menu', element_name: 'Copier' };
  const observe = arguments_ => handleCompanionMcp(call('tools/call', 3, {
    name: 'mel_observe', arguments: arguments_
  }), { ...args, observe: async input => {
    assert.deepEqual(input, options);
    return { snapshot: { elements: [] }, observation_surface: 'context_menu' };
  } });
  assert.equal((await observe(options)).status, 200);
  assert.equal((await observe({ ...options, include_screenshot: true })).status, 400);
});
