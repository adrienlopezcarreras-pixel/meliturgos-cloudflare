import test from 'node:test';
import assert from 'node:assert/strict';
import { readCompanionStatusFromD1 } from '../src/devices/companion-mcp-d1-status.js';

function fakeDb(rows) {
  return {
    prepare(sql) {
      assert.match(sql, /SELECT name, halted, last_seen_at,[\s\S]+FROM computer_devices/);
      assert.doesNotMatch(sql, /token_hash|commands|SELECT\s+\*/i);
      return { all: async () => ({ results: rows }) };
    }
  };
}

test('D1 MCP status computes freshness and halted state', async () => {
  const now = 1_800_000_000_000;
  const { devices } = await readCompanionStatusFromD1({
    DB: fakeDb([
      { name: 'Windows', halted: 0, last_seen_at: now - 1000 },
      { name: 'Stopped', halted: 1, last_seen_at: now - 1000 },
      { name: 'Old', halted: 0, last_seen_at: now - 36000 },
      { name: 'Future', halted: 0, last_seen_at: now + 1000 }
    ])
  }, now);
  assert.deepEqual(devices.map(d => [d.online, d.halted]), [
    [true, false], [true, true], [false, false], [false, false]
  ]);
  assert.equal(devices[3].last_seen_at, 0);
});

test('D1 MCP status fails closed without a database or valid result', async () => {
  await assert.rejects(readCompanionStatusFromD1({}));
  await assert.rejects(readCompanionStatusFromD1({
    DB: { prepare: () => ({ all: async () => ({}) }) }
  }));
});

test('D1 MCP status returns no credentials or command history', async () => {
  const status = await readCompanionStatusFromD1({
    DB: fakeDb([{ name: 'PC', halted: 0, last_seen_at: 1000, token_hash: 'SECRET' }])
  }, 2000);
  assert.ok(!JSON.stringify(status).includes('SECRET'));
  assert.deepEqual(Object.keys(status.devices[0]).sort(),
    ['halted', 'last_seen_at', 'name', 'online']);
});

test('status reports the version only from a recent direct engine heartbeat', async () => {
  const now = 1_800_000_000_000;
  const { devices } = await readCompanionStatusFromD1({
    DB: fakeDb([
      { engine_version: '1.5.17', engine_seen: now - 100 },
      { engine_version: '1.5.17', engine_seen: now - 35_000 },
      { engine_version: '1.5.17', engine_seen: now + 1 },
      { engine_version: 'invalid', engine_seen: now }
    ])
  }, now);
  assert.equal(devices[0].engine_version, '1.5.17');
  assert.equal(devices[0].engine_heartbeat_at, now - 100);
  assert.ok(devices.slice(1).every(device => !Object.hasOwn(device, 'engine_version')));
});

test('status identifies same-name registrations and reports when the device list is capped', async () => {
  const rows = Array.from({ length: 21 }, (_, index) => ({
    id: `device-${index}`, name: 'Shared name', platform: 'windows'
  }));
  const status = await readCompanionStatusFromD1({ DB: fakeDb(rows) });
  assert.equal(status.truncated, true);
  assert.equal(status.devices.length, 20);
  assert.deepEqual(status.devices.slice(0, 2).map(device => device.computer_id),
    ['device-0', 'device-1']);
  assert.equal(status.devices[0].platform, 'windows');
  assert.equal((await readCompanionStatusFromD1({ DB: fakeDb(rows.slice(0, 20)) })).truncated, false);
});

test('Windows availability distinguishes the engine, supervisor and stale PC', async () => {
  const now = 1_800_000_000_000;
  const fresh = { platform: 'windows', last_seen_at: now - 1 };
  const { devices } = await readCompanionStatusFromD1({ DB: fakeDb([
    { ...fresh, engine_seen: now - 1 },
    { ...fresh, supervisor_seen: now - 1 },
    { ...fresh, supervisor_seen: now + 1 },
    { ...fresh, last_seen_at: now - 50_000 }
  ]) }, now);
  assert.deepEqual(devices.map(device => device.windows_presence),
    ['engine_online', 'supervisor_only', 'engine_unconfirmed', 'offline']);
});

test('desktop version is distinct from the engine and requires a fresh Windows supervisor heartbeat', async () => {
  const now = 1_800_000_000_000;
  const pc = { platform: 'windows', last_seen_at: now - 1, supervisor_version: '2.3.21' };
  const { devices } = await readCompanionStatusFromD1({
    DB: fakeDb([
      { ...pc, supervisor_seen: now - 10, engine_version: '1.5.32', engine_seen: now - 5 },
      { ...pc, supervisor_seen: now - 10 },
      { ...pc, supervisor_seen: now - 35000 },
      { ...pc, supervisor_seen: now + 1 },
      { ...pc, supervisor_seen: now, supervisor_version: 'invalid' },
      { ...pc, supervisor_seen: now, platform: 'android' },
      { ...pc, supervisor_seen: now, last_seen_at: now - 35000 },
      { ...pc, engine_seen: now, engine_version: '1.5.32' }
    ])
  }, now);
  assert.equal(devices[0].desktop_version, '2.3.21');
  assert.equal(devices[0].desktop_heartbeat_at, now - 10);
  assert.equal(devices[0].engine_version, '1.5.32');
  assert.equal(devices[0].engine_heartbeat_at, now - 5);
  assert.equal(devices[1].desktop_version, '2.3.21');
  assert.equal(Object.hasOwn(devices[1], 'engine_version'), false);
  assert.ok(devices.slice(2).every(d => !Object.hasOwn(d, 'desktop_version') &&
    !Object.hasOwn(d, 'desktop_heartbeat_at')));
});

test('PowerShell local readiness is explicit, read-only and fails closed on stale or unknown consent', async () => {
  const now = 1_800_000_000_000;
  const pc = { platform: 'windows', last_seen_at: now - 1, engine_seen: now - 1,
    observation_engine_seen: now - 1, remote_access_flag: 1, powershell_opt_in_flag: 1 };
  const rows = [
    pc, { ...pc, halted: 1 }, { ...pc, archived_at: now - 100 },
    { ...pc, last_seen_at: now - 35000 }, { ...pc, engine_seen: now + 1 },
    { ...pc, observation_engine_seen: now - 20001 }, { ...pc, observation_engine_seen: now + 1 },
    { ...pc, remote_access_flag: 0 }, { ...pc, powershell_opt_in_flag: 0 },
    { ...pc, remote_access_flag: null }, { ...pc, powershell_opt_in_flag: '1' },
    { ...pc, platform: 'android' }
  ];
  const status = await readCompanionStatusFromD1({ DB: fakeDb(rows) }, now);
  assert.deepEqual(status.devices.map(d => d.powershell_local_readiness), [
    'local_prerequisites_met', 'halted', 'archived', 'offline', 'engine_unconfirmed',
    'engine_unconfirmed', 'engine_unconfirmed', 'remote_access_disabled', 'local_opt_in_missing',
    'consent_unconfirmed', 'consent_unconfirmed', undefined
  ]);
  assert.ok(status.devices.every(d => !Object.hasOwn(d, 'remote_access_flag') &&
    !Object.hasOwn(d, 'powershell_opt_in_flag') && !Object.hasOwn(d, 'permission_grant_id')));
});

test('command queue diagnostic is bounded to a fresh direct Windows engine heartbeat', async () => {
  const now=1_800_000_000_000;
  const pc={platform:'windows',last_seen_at:now-1,engine_seen:now-1,command_queue_seen:now-1};
  const states=["starting","supervision_failed","proposal_poll_failed","journal_read_failed","journal_delivery_failed","journal_cleanup_failed","claim_failed","halted","executing","processing_failed","completed","idle"];
  const rows=[...states.map(command_queue_state=>({...pc,command_queue_state})),
    {...pc,command_queue_state:'PRIVATE_PATH_OR_COMMAND'},
    {...pc,command_queue_state:'idle',command_queue_seen:now-20001},
    {...pc,command_queue_state:'idle',command_queue_seen:now+1},
    {...pc,command_queue_state:'idle',engine_seen:now-35000},
    {...pc,command_queue_state:'idle',platform:'android'},
    {...pc,command_queue_state:'idle',last_seen_at:now-35000}];
  const {devices}=await readCompanionStatusFromD1({DB:fakeDb(rows)},now);
  assert.deepEqual(devices.slice(0,states.length).map(d=>d.command_queue_state),states);
  assert.ok(devices.slice(states.length).every(d=>!Object.hasOwn(d,'command_queue_state')&&!Object.hasOwn(d,'command_queue_observed_at')));
  assert.ok(!JSON.stringify(devices).includes('PRIVATE_PATH_OR_COMMAND'));
});

test('engine refresh reports only bounded states from a fresh Windows supervisor, not private error text', async () => {
  const now=1_800_000_000_000;
  const pc={platform:'windows',last_seen_at:now-1,supervisor_seen:now-1,engine_refresh_at:now-10000};
  const states=['NOT_RUN','NOT_CONFIGURED','CHECKING','INVALID_REMOTE_PAYLOAD','INVALID_REMOTE_CONTRACT',
    'ENGINE_VERSION_REJECTED','CURRENT','SIGNATURE_REJECTED','SYNTAX_REJECTED','FAILED','RESTART_FAILED','UPDATED'];
  const rows=[...states.map(engine_refresh_status=>({...pc,engine_refresh_status,engine_refresh_error:'PRIVATE_PATH_OR_TOKEN'})),
    {...pc,engine_refresh_status:'PRIVATE_PATH_OR_TOKEN'},
    {...pc,engine_refresh_status:'FAILED',supervisor_seen:now-35000},
    {...pc,engine_refresh_status:'FAILED',supervisor_seen:now+1},
    {...pc,engine_refresh_status:'FAILED',platform:'android'},
    {...pc,engine_refresh_status:'FAILED',last_seen_at:now-35000},
    {...pc,engine_refresh_status:'FAILED',archived_at:now-500},
    {...pc,engine_refresh_status:'CHECKING',engine_refresh_at:now+1}];
  const {devices}=await readCompanionStatusFromD1({DB:fakeDb(rows)},now);
  assert.deepEqual(devices.slice(0,states.length).map(d=>d.engine_refresh_status),states);
  assert.equal(devices[0].engine_refresh_at,now-10000);
  assert.ok(devices.slice(states.length,-1).every(d=>!Object.hasOwn(d,'engine_refresh_status')));
  assert.equal(devices.at(-1).engine_refresh_status,'CHECKING');
  assert.equal(Object.hasOwn(devices.at(-1),'engine_refresh_at'),false);
  assert.ok(!JSON.stringify(devices).includes('PRIVATE_PATH_OR_TOKEN'));
  assert.ok(devices.every(d=>!Object.hasOwn(d,'engine_refresh_error')&&!Object.hasOwn(d,'engine_version')));
});

test('signature rejection is visible only for a fresh online non-archived Windows supervisor', async () => {
  const now=1_800_000_000_000;
  const pc={platform:'windows',last_seen_at:now-1,supervisor_seen:now-1,
    engine_refresh_status:'SIGNATURE_REJECTED',engine_refresh_at:now-10000,engine_refresh_error:'PRIVATE_PATH_OR_TOKEN'};
  const rows=[pc,
    {...pc,supervisor_seen:now-35000},
    {...pc,supervisor_seen:now+1},
    {...pc,platform:'android'},
    {...pc,last_seen_at:now-35000},
    {...pc,archived_at:now-500}];
  const {devices,truncated}=await readCompanionStatusFromD1({DB:fakeDb(rows)},now);
  assert.equal(truncated,false);
  assert.equal(devices.length,rows.length);
  assert.equal(devices[0].engine_refresh_status,'SIGNATURE_REJECTED');
  assert.equal(devices[0].engine_refresh_at,now-10000);
  assert.ok(devices.slice(1).every(d=>!Object.hasOwn(d,'engine_refresh_status')&&!Object.hasOwn(d,'engine_refresh_at')));
  assert.ok(!JSON.stringify(devices).includes('PRIVATE_PATH_OR_TOKEN'));
});

test('supervision aggregate separates halted and archived devices and never implies VIA is running', async () => {
  const { readCompanionSupervision } = await import('../src/diagnostics/companion-supervision.js');
  const now=1800000000000;
  const pc={platform:'windows',last_seen_at:now-1};
  const result=await readCompanionSupervision({DB:fakeDb([
    {...pc,engine_seen:now-1,id:'private-id',name:'private-name'},
    {...pc,supervisor_seen:now-1},
    {...pc,engine_seen:now+1},
    {...pc,last_seen_at:now-35000},
    {...pc,engine_seen:now-1,halted:1},
    {...pc,engine_seen:now-1,archived_at:now-100},
    {platform:'android',last_seen_at:now-1}
  ])},{now});
  assert.equal(result.state,'DEGRADED');
  assert.deepEqual(result.counts,{windows:5,engine_online:1,supervisor_only:1,engine_unconfirmed:1,offline:1,halted:1,archived:1,other:1});
  assert.equal(result.via.state,'UNVERIFIED');
  assert.doesNotMatch(JSON.stringify(result),/private-id|private-name/);
});
test('supervision aggregate refuses to claim health from absent or truncated observations', async () => {
  const { readCompanionSupervision } = await import('../src/diagnostics/companion-supervision.js');
  const now=1800000000000;
  assert.equal((await readCompanionSupervision({},{now})).state,'UNKNOWN');
  assert.equal((await readCompanionSupervision({DB:fakeDb([])},{now})).state,'UNVERIFIED');
  const pc={platform:'windows',last_seen_at:now-1,engine_seen:now-1};
  assert.equal((await readCompanionSupervision({DB:fakeDb([pc])},{now})).state,'ONLINE');
  assert.equal((await readCompanionSupervision({DB:fakeDb([{...pc,halted:1}])},{now})).state,'HALTED');
  assert.equal((await readCompanionSupervision({DB:fakeDb(Array.from({length:21},()=>pc))},{now})).state,'PARTIAL');
});

 test('live blocked queue states and signed journal failures remain visible without leaking private data', async () => {
  const now=1_800_000_000_000;
  const pc={platform:'windows',last_seen_at:now-1,engine_seen:now-1,command_queue_seen:now-1};
  const states=['execution_cycle_unavailable','execution_cycle_contention_retry_exhausted','receipt_pending','execution_intent_pending','local_slot_quarantined'];
  const rows=[...states.map(command_queue_state=>({...pc,command_queue_state,receipt_delivery:'quarantined'})),
    {...pc,command_queue_state:'receipt_pending',command_queue_seen:now-20001},
    {...pc,command_queue_state:'PRIVATE_PATH_OR_COMMAND',receipt_delivery:'PRIVATE_PATH_OR_COMMAND'},
    {...pc,receipt_delivery:'journal_unavailable'}];
  const {devices}=await readCompanionStatusFromD1({DB:fakeDb(rows)},now);
  assert.deepEqual(devices.slice(0,states.length).map(d=>d.command_queue_state),states);
  assert.ok(devices.slice(0,states.length).every(d=>d.receipt_delivery==='quarantined'));
  assert.ok(!Object.hasOwn(devices[states.length],'command_queue_state'));
  assert.ok(!JSON.stringify(devices).includes('PRIVATE_PATH_OR_COMMAND'));
  assert.equal(devices.at(-1).receipt_delivery,'journal_unavailable');
});

test('supervision does not report ONLINE while a fresh engine queue blocks observations', async () => {
  const { readCompanionSupervision } = await import('../src/diagnostics/companion-supervision.js');
  const now=1800000000000;
  const pc={platform:'windows',last_seen_at:now-1,engine_seen:now-1,command_queue_seen:now-1};
  for (const command_queue_state of ['receipt_pending','execution_intent_pending','local_slot_quarantined',
    'journal_read_failed','journal_delivery_failed','journal_cleanup_failed','execution_cycle_unavailable','execution_cycle_contention_retry_exhausted']) {
    const result=await readCompanionSupervision({DB:fakeDb([{...pc,command_queue_state}])},{now});
    assert.equal(result.state,'DEGRADED');
    assert.equal(result.counts.engine_online,1);
    assert.equal(result.blocked_queues,1);
    assert.equal(result.via.state,'UNVERIFIED');
  }
  const healthy=await readCompanionSupervision({DB:fakeDb([{...pc,command_queue_state:'idle'}])},{now});
  assert.equal(healthy.state,'ONLINE');
  assert.ok(!Object.hasOwn(healthy,'blocked_queues'));
  const stopped=await readCompanionSupervision({DB:fakeDb([{...pc,halted:1,command_queue_state:'execution_intent_pending'}])},{now});
  assert.equal(stopped.state,'HALTED');
  assert.ok(!Object.hasOwn(stopped,'blocked_queues'));
  const partial=await readCompanionSupervision({DB:fakeDb(Array.from({length:21},()=>({...pc,command_queue_state:'execution_intent_pending'})))},{now});
  assert.equal(partial.state,'PARTIAL');
});

test('shared observation queue classification preserves all active vetoes and excludes unknown diagnostics', async () => {
  const { isCompanionQueueState, isCompanionObservationBlockedQueueState: blocked } =
    await import('../src/devices/companion-receipt-diagnostics.js');
  const vetoes=['receipt_pending','execution_intent_pending','local_slot_quarantined',
    'journal_read_failed','journal_delivery_failed','journal_cleanup_failed','execution_cycle_unavailable','execution_cycle_contention_retry_exhausted'];
  for (const state of vetoes) {
    assert.equal(isCompanionQueueState(state),true);
    assert.equal(blocked(state),true);
  }
  for (const state of ['starting','supervision_failed','proposal_poll_failed','claim_failed','halted',
    'executing','processing_failed','completed','idle','historical_quarantine','unknown',null,undefined,{}]) {
    assert.equal(blocked(state),false);
  }
});

test('execution readiness never equates presence or consent with claimability', async () => {
  const now=1800000000000;
  const pc={platform:'windows',last_seen_at:now-1,engine_seen:now-1,
    observation_engine_seen:now-1,remote_access_flag:1,powershell_opt_in_flag:1,
    command_queue_seen:now-1,command_queue_state:'idle',receipt_delivery:'acknowledged'};
  const rows=[
    pc,
    {...pc,command_queue_state:'receipt_pending'},
    {...pc,command_queue_state:'execution_intent_pending'},
    {...pc,command_queue_state:'local_slot_quarantined'},
    {...pc,command_queue_state:'executing'},
    {...pc,command_queue_state:'idle',receipt_delivery:'quarantined'},
    {...pc,command_queue_state:'idle',receipt_delivery:'retry_pending'},
    {...pc,command_queue_seen:now-20001},
    {...pc,command_queue_state:null},
    {...pc,command_queue_state:'unknown'},
    {...pc,command_queue_state:'halted'},
    {...pc,halted:1},
    {...pc,archived_at:now-100},
    {...pc,remote_access_flag:0},
    {...pc,remote_access_flag:null},
    {...pc,last_seen_at:now-35000},
    {...pc,observation_engine_seen:now+1}
  ];
  const {devices}=await readCompanionStatusFromD1({DB:fakeDb(rows)},now);
  assert.deepEqual(devices.map(d=>d.execution_readiness),[
    'queue_reported_ready','queue_recovery_required','queue_recovery_required',
    'queue_recovery_required','busy','receipt_recovery_required','receipt_recovery_required',
    'queue_unconfirmed','queue_unconfirmed','queue_unconfirmed','halted','halted',
    'archived','local_access_disabled','unconfirmed','offline','unconfirmed'
  ]);
  assert.equal(devices[1].windows_presence,'engine_online');
  assert.equal(devices[1].powershell_local_readiness,'local_prerequisites_met');
});
