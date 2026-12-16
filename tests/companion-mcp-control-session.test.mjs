import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

import { observeCompanionForMcp, observationFailureCode, safeSnapshot } from '../src/devices/companion-mcp-control.js';

const control = readFileSync(new URL('../src/devices/companion-mcp-control.js', import.meta.url), 'utf8');
const worker = readFileSync(new URL('../src/devices/computer-companion-api.js', import.meta.url), 'utf8');
const engine = readFileSync(new URL('../assets/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');

function assertCanonicalEngineVersion() {
  const canonical = worker.match(/CURRENT_COMPANION_ENGINE_VERSION="(\d+\.\d+\.\d+)"/);
  const native = engine.match(/\$Version = "(\d+\.\d+\.\d+)"/);
  const distribution = readFileSync(new URL('../dist/MEL-Computer-Companion.ps1', import.meta.url), 'utf8');
  assert.ok(canonical, 'canonical Worker engine version must exist');
  assert.ok(native, 'native engine version must exist');
  assert.equal(native[1], canonical[1], 'native version must match Worker');
  assert.equal(distribution.match(/\$Version = "(\d+\.\d+\.\d+)"/)?.[1], canonical[1], 'distribution version must match Worker');
}

function extract(source, startToken, endToken) {
  const start = source.indexOf(startToken);
  const end = source.indexOf(endToken, start);
  assert.ok(start >= 0 && end > start, 'source function boundaries must exist');
  return source.slice(start, end);
}

test('Companion heartbeat reports its real Windows session and interactive desktop status', () => {
  assertCanonicalEngineVersion();
  assert.match(engine, /windows_session_id\s*=\s*\[int\]\[System\.Diagnostics\.Process\]::GetCurrentProcess\(\)\.SessionId/);
  assert.match(engine, /windows_interactive\s*=\s*\(-not \$Headless -and \[Environment\]::UserInteractive\)/);
  assert.match(worker, /patch\.windows_session_id=Number\.isSafeInteger\(sessionId\)&&sessionId>=0\?sessionId:null/);
  assert.match(worker, /patch\.windows_interactive=b\.windows_interactive===true/);
});

test('MCP observer refuses Session 0, non-interactive processes and missing screen dimensions', () => {
  const source = extract(control, 'function rowToDevice(', '\nasync function getCompanionDevice');
  const rowToDevice = new Function('fail', 'safeText', 'parseJson', 'DEVICE_ONLINE_MAX_AGE_MS', 'COMPANION_OBSERVATION_HEARTBEAT_MAX_AGE_MS', source + '; return rowToDevice;')(
    code => { const error = new Error(code); error.code = code; throw error; },
    value => typeof value === 'string' ? value.trim() : '',
    value => { try { return JSON.parse(value); } catch { return {}; } },
    35_000,
    20_000
  );
  const now = 1_800_000_000_000;
  const row = {
    id: 'pc-1', name: 'Windows', platform: 'windows', halted: 0,
    capabilities: '["computer.use"]', allowed_apps: '["firefox"]',
    last_seen_at: now - 1000,
    metadata: JSON.stringify({
      remote_access_enabled: true,
      engine_heartbeat_at: now - 1000,
      windows_session_id: 1,
      windows_interactive: true,
      screen: { x: 0, y: 0, width: 1920, height: 1080 }
    })
  };
  assert.equal(rowToDevice(row, now).windows_session_id, 1);
  for (const [patch, code] of [
    [{ windows_session_id: 0 }, 'COMPANION_INTERACTIVE_SESSION_UNVERIFIED'],
    [{ windows_session_id: null }, 'COMPANION_INTERACTIVE_SESSION_UNVERIFIED'],
    [{ windows_interactive: false }, 'COMPANION_INTERACTIVE_SESSION_UNVERIFIED'],
    [{ screen: { width: 0, height: 1080 } }, 'COMPANION_SCREEN_UNAVAILABLE']
  ]) {
    const metadata = { ...JSON.parse(row.metadata), ...patch };
    assert.throws(() => rowToDevice({ ...row, metadata: JSON.stringify(metadata) }, now),
      error => error.code === code);
  }
});

test('idempotency table is keyed by owner, device and caller-supplied key', () => {
  assert.match(control, /PRIMARY KEY\(owner_id, computer_id, idempotency_key\)/);
  assert.match(control, /ON CONFLICT\(owner_id,computer_id,idempotency_key\) DO NOTHING/);
  assert.match(control, /idempotent_replay: true/);
  assert.match(control, /IDEMPOTENCY_RETENTION_MS/);
});

test('image retrieval is bound to the exact successful command and R2 metadata', () => {
  assert.match(control, /row\.status !== "SUCCEEDED"/);
  assert.match(control, /object\.customMetadata\?\.deviceId/);
  assert.match(control, /object\.customMetadata\?\.commandId/);
  assert.match(control, /IMAGE_MAX_BYTES/);
  assert.match(control, /visually_verified: false/);
});

test('Halt revokes queued proposals and pending or running commands without remote rearm', () => {
  assert.match(control, /SET halted=1 WHERE id=\?/);
  assert.match(control, /status IN \('PENDING','CLAIMED','AUTHORIZED_ONCE'\)/);
  assert.match(control, /status IN \('PENDING','RUNNING'\)/);
  assert.match(control, /LOCAL_PC_ONLY/);
});

test('signed text entry is bounded, Unicode-safe, confirmed locally and requires an editable focus', () => {
  assert.match(worker, /windows\.input\.type/);
  assert.match(worker, /INVALID_TYPED_TEXT/);
  assert.match(worker, /encodedBytes|new TextEncoder\(\)\.encode\(encoded\)/);
  assert.match(engine, /function Confirm-SignedAction/);
  assert.match(engine, /TextBox/);
  assert.match(engine, /ReadOnly = \$true/);
  assert.match(engine, /function Assert-FocusedEditable/);
  assert.match(engine, /Type-Text \$typedText/);
  assert.match(engine, /SIGNED_PROPOSAL_FOCUSED_CONTROL_NOT_EDITABLE/);
  assertCanonicalEngineVersion();
});

test('UIA password fields never expose their value in MCP observations', () => {
  assert.match(control, /element\?\.is_password === true/);
  assert.match(control, /element\?\.id/);
  const snapshotStart = control.indexOf('function safeSnapshot(');
  const snapshotEnd = control.indexOf('\nfunction bytesToBase64', snapshotStart);
  assert.ok(snapshotStart >= 0 && snapshotEnd > snapshotStart);
  const safeSnapshot = new Function('safeText', control.slice(snapshotStart, snapshotEnd) + '; return safeSnapshot;')(
    value => typeof value === 'string' ? value.trim().slice(0, 180) : ''
  );
  const output = safeSnapshot({ elements: [
    { i: 1, type: 'Edit', name: '', id: 'txtPassword', value: 'secret-123' },
    { i: 2, type: 'Edit', name: 'Login', id: 'username', value: 'adrien', w: 100, h: 40 },
    { i: 3, type: 'Edit', name: '', id: 'field-3', is_password: true, value: 'secret-456' },
    { i: 4, type: 'Edit', name: 'Login', id: 'secondary-username' }
  ] });
  assert.equal(output.elements[0].value, null);
  assert.equal(output.elements[1].value, 'adrien');
  assert.equal(output.elements[1].width, 100);
  assert.equal(output.elements[1].height, 40);
  assert.equal(output.elements[2].value, null);
  assert.equal(output.elements[0].automation_id, undefined);
  assert.equal(output.elements[2].automation_id, undefined);
  assert.equal(output.elements[1].automation_id, 'username');
  assert.equal(output.elements[3].automation_id, 'secondary-username');
});

test('native snapshot prioritizes the focused editor and avoids reading password values', () => {
  const start = engine.indexOf('function Get-UiSnapshot');
  const end = engine.indexOf('function Perform-Step', start);
  const snapshot = engine.slice(start, end);
  assert.match(snapshot, /IsOffscreenProperty, \$false/);
  assert.match(snapshot, /elseif \(\$prioritizeFocused\) \{ -1 \}/);
  assert.match(snapshot, /-not \$cur\.IsPassword -and \$type -in/);
  assert.doesNotMatch(snapshot, /foreach \(\$candidate in \$descendants\)/);
});

test('observation queues the Windows plan with registered JSON capabilities and apps', async () => {
  const row = {
    id: 'pc-1', platform: 'windows', last_seen_at: Date.now() - 1000,
    capabilities: '["computer.use"]', allowed_apps: '["notepad"]',
    metadata: JSON.stringify({
      remote_access_enabled: true, engine_heartbeat_at: Date.now() - 1000,
      windows_session_id: 1, windows_interactive: true, screen: { width: 1920, height: 1080 }
    })
  };
  const reachedQueue = new Error('queue reached');
  let expectedSteps = ['ui.snapshot', 'screen.capture'];
  let expectedWait;
  const DB = { prepare(sql) {
    if (sql.startsWith('SELECT')) return { bind: () => ({ first: async () => row }) };
    assert.match(sql, /INSERT INTO computer_commands/);
    return { bind(_id, device, _session, planJson) {
      const plan = JSON.parse(planJson);
      assert.equal(device, 'pc-1');
      assert.deepEqual(plan.device.capabilities, ['computer.use']);
      assert.deepEqual(plan.sandbox.allowed_apps, ['notepad']);
      assert.deepEqual(plan.steps.map(step => step.action), expectedSteps);
      assert.equal(plan.steps[0].wait_for_ui_change_ms, expectedWait);
      return { run: async () => { throw reachedQueue; } };
    } };
  } };
  await assert.rejects(observeCompanionForMcp({ DB }, { computer_id: 'pc-1' }), reachedQueue);
  expectedSteps = ['ui.snapshot'];
  expectedWait = 1250;
  await assert.rejects(observeCompanionForMcp({ DB }, { computer_id: 'pc-1', include_screenshot: false, wait_for_ui_change_ms: expectedWait }), reachedQueue);
});

test('Express resumes inside the retained event window and signals a reset or gap', async () => {
  const { resumeExpressEvents } = await import('../src/devices/companion-mcp-control.js');
  const epoch = 'a'.repeat(32);
  const snapshot = { ui_event_epoch: epoch, ui_events: [
    { sequence: 3, kind: 'focus' }, { sequence: 4, kind: 'foreground' }
  ] };
  assert.equal(resumeExpressEvents(snapshot).status, 'initial');
  assert.deepEqual(resumeExpressEvents(snapshot, { epoch, sequence: 3 }), {
    status: 'continuous', cursor: { epoch, sequence: 4 }, events: [snapshot.ui_events[1]]
  });
  for (const [cursor, status] of [
    [{ epoch, sequence: 1 }, 'gap'], [{ epoch: 'b'.repeat(32), sequence: 4 }, 'reset']
  ]) {
    assert.deepEqual(resumeExpressEvents(snapshot, cursor), { status, cursor: { epoch, sequence: 4 }, events: [] });
  }
  assert.deepEqual(resumeExpressEvents({}), { status: 'unavailable' });
});

test('Express refuses to report continuity when a retained event is missing', async () => {
  const { resumeExpressEvents } = await import('../src/devices/companion-mcp-control.js');
  const epoch = 'a'.repeat(32);
  const snapshot = { ui_event_epoch: epoch, ui_events: [
    { sequence: 3, kind: 'focus' }, { sequence: 5, kind: 'foreground' }
  ] };
  assert.deepEqual(resumeExpressEvents(snapshot, { epoch, sequence: 2 }), {
    status: 'gap', cursor: { epoch, sequence: 5 }, events: []
  });
});

test('receipt lookup only reports a fresh confirmation for the matching claimed request', async () => {
  const { awaitCompanionProposalForMcp } = await import('../src/devices/companion-mcp-control.js');
  const requestId = 'a'.repeat(32);
  const progress = { request_id: requestId, display: 'window_foreground',
    consent_path: 'prompt_grant_not_applicable', reported_at: Date.now() };
  const DB = { prepare: sql => ({ bind: () => ({ first: async () =>
    ({ status: 'CLAIMED', expires_at: Math.floor(Date.now() / 1000) + 30, halted: 0,
      consent_metadata: JSON.stringify({ remote_access_enabled: true, signed_consent_progress: progress }) })
  }) }) };
  const read = () => awaitCompanionProposalForMcp({ DB }, { computer_id: 'pc-1', request_id: requestId });
  assert.equal((await read()).confirmation.display, 'window_foreground');
  progress.request_id = 'b'.repeat(32);
  assert.equal((await read()).confirmation, undefined);
  progress.request_id = requestId;
  progress.reported_at -= 60_000;
  assert.equal((await read()).confirmation, undefined);
});

test('observation timeout preserves only consistent, safe queue diagnostics', () => {
  const timeout = { code: 'COMPUTER_AGENT_TIMEOUT' };
  const secret = 'DO_NOT_EXPOSE';
  for (const [command, expected] of [
    [{ ...timeout, timeout_diagnostics: { command_status: 'PENDING', phase: 'NOT_CLAIMED', command: secret } }, 'COMPUTER_AGENT_TIMEOUT_NOT_CLAIMED'],
    [{ ...timeout, timeout_diagnostics: { command_status: 'RUNNING', phase: 'CLAIMED_NO_RESULT', command: secret } }, 'COMPUTER_AGENT_TIMEOUT_CLAIMED_NO_RESULT'],
    [{ ...timeout, timeout_diagnostics: { command_status: 'PENDING', phase: 'CLAIMED_NO_RESULT' } }, 'COMPUTER_AGENT_TIMEOUT'],
    [{ ...timeout, timeout_diagnostics: { command_status: 'SUCCEEDED', phase: 'UNKNOWN' } }, 'COMPUTER_AGENT_TIMEOUT'],
    [timeout, 'COMPUTER_AGENT_TIMEOUT'],
    [{ code: 'COMPUTER_COMMAND_CANCELLED', timeout_diagnostics: { command_status: 'PENDING', phase: 'NOT_CLAIMED' } }, 'COMPUTER_COMMAND_CANCELLED'],
    [null, 'COMPANION_OBSERVE_FAILED']
  ]) {
    assert.equal(observationFailureCode(command), expected);
    assert.ok(!observationFailureCode(command).includes(secret));
  }
  assert.match(control, /if \(command\?\.ok !== true && !recoverableSensitive\) throw fail\(observationFailureCode\(command\)\)/);
  assert.match(control, /const recoverableSensitive = include_screenshot && command\?\.ok !== true &&\s*command\?\.code === "COMPANION_SCREENSHOT_SENSITIVE_CONTENT" &&\s*outputs\.length === 1 && outputs\[0\]\?\.action === "ui\.snapshot"/);
}); 

test('native screenshot refusal preserves only a valid redacted partial snapshot', async () => {
  const source = extract(control, 'export async function observeCompanionForMcp(', '\nasync function ensureIdempotencyTable').replace('export async function', 'async function');
  const fail = code => Object.assign(new Error(code), { code });
  const createObserver = command => new Function(
    'getCompanionDevice', 'runCompanionCommand', 'safeSnapshot', 'observationFailureCode',
    'fail', 'describeUniversalPilotage', 'readCommandScreenshot', 'signalCompanionWorkReady', 'crypto',
    source + '; return observeCompanionForMcp;'
  )(
    async () => ({ id: 'pc-1' }), async () => command, safeSnapshot, observationFailureCode,
    fail, snapshot => ({ screenshot: snapshot.sensitive_content_detected ? 'withheld' : 'available' }),
    async () => { throw new Error('must never read a refused screenshot'); }, () => {}, { randomUUID: () => 'test-session' }
  );
  const code = 'COMPANION_SCREENSHOT_SENSITIVE_CONTENT';
  const secret = 'ghp_' + 'Z'.repeat(36);
  const partial = { action: 'ui.snapshot', input_context: 'a'.repeat(64), elements: [
    { type: 'Button', name: 'Create token' }, { type: 'Text', name: secret }
  ] };
  const observe = createObserver({ ok: false, code, outputs: [partial] });
  const result = await observe({}, { computer_id: 'pc-1' });
  assert.equal(result.screenshot_withheld, true);
  assert.equal(result.snapshot.sensitive_content_detected, true);
  assert.equal(result.pilotage.screenshot, 'withheld');
  assert.equal(result.snapshot.input_context, undefined);
  assert.equal(result.snapshot.elements[0].name, 'Create token');
  assert.equal(result.image_base64, undefined);
  assert.ok(!JSON.stringify(result).includes(secret));
  for (const outputs of [undefined, [], [{ action: 'screen.capture' }], [partial, { action: 'screen.capture' }]]) {
    await assert.rejects(createObserver({ ok: false, code, outputs })({}, { computer_id: 'pc-1' }), { code });
  }
  await assert.rejects(observe({}, { computer_id: 'pc-1', include_screenshot: false }), { code });
  await assert.rejects(createObserver({ ok: false, code: 'COMPUTER_AGENT_TIMEOUT', outputs: [partial] })({}, { computer_id: 'pc-1' }), { code: 'COMPUTER_AGENT_TIMEOUT' });
});

test('observation redacts credential-shaped text labels, values, identifiers and titles', () => {
  const token = 'cfut_' + 'X'.repeat(48);
  const github = 'ghp_' + 'Y'.repeat(36);
  const bearer = 'Z'.repeat(32);
  const result = safeSnapshot({
    window_title: 'API Tokens | Cloudflare',
    open_windows: [{ process: 'firefox', title: token }],
    elements: [
      { i: 1, type: 'Text', name: token },
      { i: 2, type: 'Text', name: 'Authorization: Bearer ' + bearer },
      { i: 3, type: 'Edit', name: 'ordinary editor', id: github, value: token },
      { i: 4, type: 'Button', name: 'Create token' },
      { i: 5, type: 'Edit', name: 'Login', value: 'ordinary text' }
    ]
  });
  const serialized = JSON.stringify(result);
  for (const secret of [token, github, bearer]) assert.ok(!serialized.includes(secret));
  assert.equal(result.elements[0].name, '[REDACTED]');
  assert.equal(result.elements[1].name, 'Authorization: Bearer [REDACTED]');
  assert.equal(result.elements[3].name, 'Create token');
  assert.equal(result.elements[4].value, 'ordinary text');
  assert.equal(result.sensitive_content_detected, true);
});

test('screenshot delivery guard detects sensitive pages even without a visible credential', () => {
  for (const window_title of ['API Tokens | Cloudflare', 'Actions secrets · owner/repo']) {
    assert.equal(safeSnapshot({ window_title }).sensitive_content_detected, true);
  }
  assert.equal(safeSnapshot({ window_title: 'Notepad', elements: [{type: 'Text', name: 'ordinary content'}] }).sensitive_content_detected, undefined);
  const late = Array.from({length: 151}, () => ({type: 'Text', name: 'ordinary content'}));
  late[150].name = 'cfut_' + 'Q'.repeat(40);
  assert.equal(safeSnapshot({ elements: late }).sensitive_content_detected, true);
  assert.match(control, /if \(recoverableSensitive \|\| snapshot\.sensitive_content_detected\)/);
  assert.match(control, /screenshot_withheld: true/);
  assert.doesNotMatch(control, /throw fail\("COMPANION_SCREENSHOT_SENSITIVE_CONTENT"\)/);
});

test('sensitive background window and native sensitivity flag deny screenshot delivery', () => {
  assert.equal(safeSnapshot({window_title:'Notepad', open_windows:[{title:'Actions secrets · owner/repo', process:'firefox'}]}).sensitive_content_detected, true);
  assert.equal(safeSnapshot({window_title:'Notepad', sensitive_content_detected:true}).sensitive_content_detected, true);
});

test('native UIA redacts names and IDs before emitting elements, and values before truncation', () => {
  const snapshot = extract(engine, 'function Get-UiSnapshot(', '\nfunction Perform-Step');
  assert.match(snapshot, /\$name = Protect-ObservationText \$rawName/);
  assert.match(snapshot, /\$safeId = Protect-ObservationText \$rawId/);
  assert.match(snapshot, /id = \$safeId/);
  assert.ok(snapshot.indexOf('$value = Protect-ObservationText $value') < snapshot.indexOf('if ($value.Length -gt 500)'));
  assert.match(snapshot, /sensitive_content_detected = \$sensitiveContentDetected/);
  assert.match(engine, /sensitive_content_detected=\$snapshot\.sensitive_content_detected/);
});

test('native capture refuses detected sensitive content before capturing and before upload', () => {
  for (const [start,end] of [
    ['function Upload-Screenshot(', '\nfunction Upload-BrowserScreenshot('],
    ['function Upload-BrowserScreenshot(', '\nfunction ']
  ]) {
    const source = extract(engine,start,end);
    assert.match(source, /Assert-ObservationCapturePrivacy\s+\[byte\[\]\]\$bytes = Capture-PngBytes[^\n]*\n\s+Assert-ObservationCapturePrivacy/);
  }
  assert.match(engine, /throw 'COMPANION_SCREENSHOT_SENSITIVE_CONTENT'/);
});

test('native Express observation redacts foreground title before emitting it', () => {
  const express = extract(engine, 'function Get-ExpressUiSnapshot {', '\nfunction Active-Window');
  assert.match(express, /window_title = \(Protect-ObservationText \$title\.ToString\(\)\)/);
  assert.match(express, /sensitive_content_detected = \(Test-SensitiveObservationText \$title\.ToString\(\)\)/);
});


test('UIA element coordinates are screen centers, distinct from window geometry', () => {
  const output = safeSnapshot({ elements: [{ i: 1, type: 'Button', name: 'Firefox', x: 116, y: 1044, w: 66, h: 72 }],
    open_windows: [{ process: 'firefox', title: 'Browser', window_handle: '123', geometry: { x: -11, y: -11, width: 1942, height: 1030 } }] });
  assert.equal(output.element_coordinates, 'virtual-desktop-center');
  assert.equal(output.geometry_coordinates, 'virtual-desktop-top-left');
  assert.equal(output.elements[0].x, 116);
  assert.equal(output.elements[0].y, 1044);
  assert.equal(output.elements[0].width, 66);
  assert.deepEqual(output.open_windows[0].geometry, { x: -11, y: -11, width: 1942, height: 1030 });
  assert.equal(safeSnapshot({}).element_coordinates, undefined);
  const native = extract(engine, 'function Get-UiSnapshot(', '\nfunction Perform-Step');
  assert.ok(native.includes('$rect.X + $rect.Width / 2'));
  assert.ok(native.includes('$rect.Y + $rect.Height / 2'));
});


test('guarded Firefox text context is opaque and omitted on sensitive or malformed snapshots', () => {
  const token = 'a'.repeat(64);
  assert.equal(safeSnapshot({input_context:token}).input_context,token);
  for(const snapshot of [
    {input_context:'wrong'},
    {input_context:'A'.repeat(64)},
    {input_context:token,sensitive_content_detected:true},
    {input_context:token,elements:[{is_password:true}]},
  ]) assert.equal(safeSnapshot(snapshot).input_context,undefined);
});

test('guarded Firefox text context is included in signed payload and idempotency comparison, never claimed by legacy engine', () => {
  const mcp = readFileSync(new URL('../src/devices/companion-mcp-readonly.js', import.meta.url),'utf8');
  assert.match(mcp,/expected_input_context: \{ type: "string", pattern: "\^\[a-f0-9\]\{64\}\$"/);
  assert.match(mcp,/Object\.hasOwn\(args, "expected_input_context"\) && \(args\.action !== "windows\.input\.type"/);
  assert.match(control,/expected_input_context: args\.expected_input_context/);
  assert.match(worker,/INVALID_EXPECTED_INPUT_CONTEXT/);
  assert.match(worker,/expected_input_context:expectedContext/);
  assert.match(worker,/expectedContext!==undefined\?"1\.5\.36"/);
  assert.match(worker,/payload\.expected_input_context!==undefined&&\(!supportsInputContext\|\|!versionAtLeast/);
  assert.match(engine,/input_context_binding=1/);
  const action=extract(engine,'function Invoke-SignedProposal','function Poll-SignedProposalOnce');
  assert.ok(action.indexOf('Assert-SignedInputContext $foreground $inputContext') < action.indexOf('Confirm-SignedAction'));
  assert.match(action,/Type-Text \$typedText \$foreground \$inputContext/);
  const paste=engine.slice(engine.indexOf('function Type-Text'),engine.indexOf('function Type-Text')+2500);
  assert.ok(paste.indexOf('Assert-SignedInputContext $ExpectedForeground $ExpectedContext') < paste.indexOf('SendWait("^v")'));
  const identity=extract(engine,'function Get-SignedInputContext','function Assert-SignedInputContext');
  assert.match(identity,/TabsToolbar/);
  assert.match(identity,/SelectionItemPattern/);
  assert.match(identity,/GetRuntimeId\(\)/);
  assert.match(identity,/\$selected\.Count -ne 1/);
  assert.doesNotMatch(identity,/ValuePattern|DocumentRange/);
});

test('fresh unresolved journal blocks active MCP observations without inserting a command', async () => {
  const blocked = ['receipt_pending', 'execution_intent_pending', 'local_slot_quarantined',
    'journal_read_failed', 'journal_delivery_failed',
    'journal_cleanup_failed', 'execution_cycle_unavailable'];
  const now = Date.now();
  const metadata = { remote_access_enabled: true, engine_heartbeat_at: now,
    windows_session_id: 1, windows_interactive: true, screen: { width: 1920, height: 1080 } };
  const reachedQueue = new Error('queue reached');
  let inserts = 0;
  const DB = { prepare(sql) {
    if (sql.startsWith('SELECT')) return { bind: () => ({ first: async () => ({
      id: 'pc-1', platform: 'windows', last_seen_at: now,
      capabilities: '["computer.use"]', allowed_apps: '["notepad"]',
      metadata: JSON.stringify(metadata)
    }) }) };
    assert.match(sql, /INSERT INTO computer_commands/);
    inserts++;
    return { bind: () => ({ run: async () => { throw reachedQueue; } }) };
  } };
  const observe = args => observeCompanionForMcp({ DB }, { computer_id: 'pc-1', ...args });
  for (const state of blocked) {
    metadata.command_queue_diag = { state, received_at: now };
    await assert.rejects(observe({}), { code: 'COMPANION_OBSERVATION_QUEUE_BLOCKED' });
    await assert.rejects(observe({ include_screenshot: false }), { code: 'COMPANION_OBSERVATION_QUEUE_BLOCKED' });
  }
  const heartbeat = await observe({ observation_surface: 'express', event_source: 'heartbeat', include_screenshot: false });
  assert.equal(heartbeat.event_source, 'heartbeat');
  assert.deepEqual(heartbeat.snapshot, {});
  assert.equal(inserts, 0);
  // An archival-only quarantine must not prevent a new observation request.
  // This asserts admission to the normal queue, not execution or replay.
  metadata.command_queue_diag = { state: 'historical_quarantine', received_at: now };
  await assert.rejects(observe({ include_screenshot: false }), reachedQueue);
  assert.equal(inserts, 1);
  for (const diag of [{ state: 'receipt_pending', received_at: now - 60_000 },
    { state: 'idle', received_at: now }, { state: 'receipt_pending', received_at: now + 60_000 },
    { state: 'receipt_pending', received_at: 'invalid' }, undefined]) {
    metadata.command_queue_diag = diag;
    await assert.rejects(observe({}), reachedQueue);
  }
  assert.equal(inserts, 6);
});

test('ordinary administrative surfaces preserve nonsecret editable values and fresh input context', () => {
  for (const window_title of [
    'Workers & Pages | Cloudflare',
    'Repository settings - GitHub',
    'Windows Settings'
  ]) {
    const input_context = 'a'.repeat(64);
    const out = safeSnapshot({
      window_title, input_context,
      elements: [{type:'Edit', name:'Display name', value:'Example'}]
    });
    assert.equal(out.sensitive_content_detected, undefined, window_title);
    assert.equal(out.elements[0].value, 'Example', window_title);
    assert.equal(out.input_context, input_context, window_title);
  }
});

test('credential administration surfaces keep password values and input context protected', () => {
  for (const window_title of ['API Tokens | Cloudflare', 'Actions secrets - owner/repo']) {
    const out = safeSnapshot({
      window_title, input_context:'a'.repeat(64),
      elements:[{type:'Edit', name:'Password', is_password:true, value:'synthetic-fixture'}]
    });
    assert.equal(out.sensitive_content_detected, true, window_title);
    assert.equal(out.elements[0].value, null, window_title);
    assert.equal(out.input_context, undefined, window_title);
  }
});
