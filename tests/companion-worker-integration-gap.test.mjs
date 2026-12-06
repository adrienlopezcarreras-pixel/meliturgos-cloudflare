import test from 'node:test';
import assert from 'node:assert/strict';
import {readFileSync} from 'node:fs';
const worker=readFileSync(new URL('../src/devices/computer-companion-api.js',import.meta.url),'utf8');
test('live Companion pre-input gate remains one-use and owner STOP aware',()=>{
 const start=worker.indexOf('async function deviceProposalState(');
 const end=worker.indexOf('export async function maybeHandleComputerApi(',start);
 assert.ok(start>=0&&end>start,'deviceProposalState must exist');
 const body=worker.slice(start,end);
 for(const guard of [
  'status=\'AUTHORIZED_ONCE\'',
  "status='CLAIMED'",
  "halted=0",
  "remote_access_enabled",
  "windows_session_id",
  "windows_interactive",
  "last_seen_at",
  "PROPOSAL_ALREADY_CONSUMED",
 ])assert.ok(body.includes(guard),'missing pre-input gate: '+guard);
 assert.ok(body.includes('Number(used?.meta?.changes)===1'),'only one atomic transition may authorize input');
});
test('live Companion claim preserves signed-first and exclusive device arbitration',()=>{
 const start=worker.indexOf('async function deviceNextProposal(');
 const end=worker.indexOf('async function deviceProposalReceipt(',start);
 assert.ok(start>=0&&end>start,'poll and receipt handlers must exist');
 const body=worker.slice(start,end);
 const sign=body.indexOf('const signature=await proposalSign(');
 const claim=body.indexOf("SET status='CLAIMED'");
 assert.ok(sign>=0&&claim>sign,'signed proposal must be prepared before claiming');
 assert.ok(body.includes("active.status IN ('CLAIMED','AUTHORIZED_ONCE')"),'competing device claim must block');
 assert.ok(body.includes("SET status='PENDING'"),'abort before delivery must release only unreturned claim');
});
test('legacy Worker is not incorrectly presented as mission-bound',()=>{
 assert.ok(!worker.includes('companion_mission_proposal_bindings'),'mission provenance is not yet integrated');
});

test('opt-in mission enforcement fails closed across all legacy input stages',()=>{
 const segments=[
  ['async function submitSignedProposalBody(', 'async function proposeSignedCompanionActionForVerifiedOwner(', 'COMPANION_MISSION_ROUTE_NOT_READY'],
  ['async function deviceNextProposal(', 'async function deviceProposalReceipt(', 'status:204'],
  ['async function deviceProposalState(', 'export async function maybeHandleComputerApi(', 'permitted:false'],
 ];
 for(const [start,end,expected] of segments){
  const a=worker.indexOf(start),b=worker.indexOf(end,a);
  assert.ok(a>=0&&b>a,'missing live Worker stage '+start);
  const body=worker.slice(a,b);
  const flag=body.indexOf('env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true"');
  assert.ok(flag>=0,'missing enforcement fence '+start);
  assert.ok(body.slice(flag,flag+230).includes(expected),'fence must deny '+start);
 }
});

test('mission inventory endpoint is owner-only, opt-in and read-only',()=>{
 const start=worker.indexOf('async function ownerMissionInventory(');
 const end=worker.indexOf('async function ownerStatus(',start);
 assert.ok(start>=0&&end>start,'inventory endpoint must exist');
 const body=worker.slice(start,end);
 assert.ok(body.includes('requireAuth(request,env)'),'must require owner authentication');
 assert.ok(body.includes('COMPANION_MISSION_INVENTORY_ENABLED'),'must be disabled by default');
 assert.ok(body.includes('SELECT id,halted FROM computer_devices WHERE id=? LIMIT 1'),'must require registered device');
 assert.ok(body.includes('readCompanionSixMissionInventory'),'must use read-only observer');
 assert.ok(body.includes('response.headers.set("cache-control","no-store")'),'owner inventory snapshots must not be cached');
 assert.ok(!/\b(UPDATE|DELETE|INSERT)\b/.test(body),'must not mutate state');
 assert.ok(worker.includes('url.pathname==="/api/computer/v1/mission-inventory"&&request.method==="GET"'));
});

test('owner STOP revokes proposals and cancels commands before optional mission quarantine',()=>{
 const start=worker.indexOf('async function ownerHalt(');
 const end=worker.indexOf('const PC_CONTROL_ACTIONS=',start);
 assert.ok(start>=0&&end>start);
 const body=worker.slice(start,end);
 const persisted=body.indexOf('UPDATE computer_devices SET halted=?');
 const quarantine=body.indexOf("UPDATE companion_mission_leases SET state='RELEASING'");
 const revoke=body.indexOf('revokeOpenCompanionProposals(env,id)');
 const pending=body.indexOf('COMPUTER_HALT_QUEUE_CANCELLATION_FAILED');
 const running=body.indexOf('COMPUTER_HALT_RUNNING_CANCELLATION_FAILED');
 assert.ok(persisted>=0&&revoke>persisted&&quarantine>revoke);
 assert.ok(pending>revoke&&running>pending&&quarantine>running,'quarantine failure must not skip command cancellation');
 assert.ok(body.includes('COMPANION_MISSION_LEASE_ENFORCEMENT==="true"'));
 assert.ok(body.includes('COMPANION_MISSION_STOP_QUARANTINE_UNAVAILABLE'));
 assert.ok(!body.includes("state='EXPIRED'"),'STOP must not release a slot');
});

test('owner RESUME refuses locked or unknown mission lease state in enforcement mode',()=>{
 const start=worker.indexOf('async function ownerHalt(');
 const end=worker.indexOf('const PC_CONTROL_ACTIONS=',start);
 assert.ok(start>=0&&end>start);
 const body=worker.slice(start,end);
 const resume=body.indexOf('COMPANION_MISSION_RESUME_LEASE_LOCKED');
 const update=body.indexOf('UPDATE computer_devices SET halted=?');
 assert.ok(resume>=0&&update>resume,'lease guard must run before clearing owner STOP');
 assert.ok(body.includes("state IN ('ACTIVE','RELEASING')"));
 assert.ok(body.includes('COMPANION_MISSION_RESUME_LEASE_STATE_UNAVAILABLE'));
 assert.ok(body.includes('COMPANION_MISSION_LEASE_ENFORCEMENT==="true"'));
});

test('owner inventory fails closed when D1 device lookup or STOP state is unknown',()=>{
 const start=worker.indexOf('async function ownerMissionInventory(');
 const end=worker.indexOf('async function ownerStatus(',start);
 assert.ok(start>=0&&end>start);
 const body=worker.slice(start,end);
 assert.ok(body.includes('COMPANION_MISSION_DEVICE_LOOKUP_UNAVAILABLE'));
 assert.ok(body.includes('COMPANION_MISSION_OWNER_STOP_STATE_UNKNOWN'));
 assert.ok(body.includes('registered.halted!==0&&registered.halted!==1'));
 assert.ok(body.includes('ownerHalted:registered.halted===1'));
});

test('opt-in mission enforcement also blocks legacy owner command queue and MCP PowerShell',()=>{
 for(const [start,end] of [
  ['async function ownerCommand(', 'async function ownerMissionInventory('],
  ['async function ownerPcControl(', 'async function ownerHalt('],
 ]){
  const a=worker.indexOf(start),b=worker.indexOf(end,a);
  assert.ok(a>=0,'missing legacy entry '+start);
  const body=worker.slice(a,b>a?b:a+1200);
  const flag=body.indexOf('env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true"');
  assert.ok(flag>=0,'legacy entry lacks mission enforcement fence: '+start);
  assert.ok(body.slice(flag,flag+140).includes('COMPANION_MISSION_ROUTE_NOT_READY'));
 }
});

test('exclusive mission mode never delivers unbound legacy queued commands',()=>{
 const start=worker.indexOf('async function claim(env,a){');
 assert.ok(start>=0,'legacy device claim handler must exist');
 const body=worker.slice(start,start+450);
 assert.ok(body.includes('env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true"'));
 assert.ok(body.includes('COMPANION_MISSION_ROUTE_NOT_READY'));
 const denied=body.indexOf('COMPANION_MISSION_ROUTE_NOT_READY');
 const queued=worker.indexOf('SELECT * FROM computer_commands WHERE device_id=? AND status=?',start);
 assert.ok(denied>=0&&queued>start+denied,'exclusive fence must precede queued command lookup');
});

test('exclusive mission mode fences legacy desktop, sovereignty and power actions',()=>{
 for(const name of ['ownerDesktopViewRequest','ownerSovereigntyCommand','ownerPower']){
  const start=worker.indexOf('async function '+name+'(request,env){');
  assert.ok(start>=0,'missing legacy owner action '+name);
  const body=worker.slice(start,start+360);
  assert.ok(body.includes('env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true"'),name+' must require mission route');
  assert.ok(body.includes('COMPANION_MISSION_ROUTE_NOT_READY'),name+' must fail closed');
 }
});

test('exclusive mission mode refuses legacy device revocation before deleting provenance',()=>{
 const start=worker.indexOf('async function ownerRevoke(request,env){');
 const end=worker.indexOf('async function asset(',start);
 assert.ok(start>=0&&end>start,'legacy revoke handler must exist');
 const body=worker.slice(start,end);
 const fence=body.indexOf('COMPANION_MISSION_REVOCATION_NOT_READY');
 assert.ok(body.includes('env.COMPANION_MISSION_LEASE_ENFORCEMENT==="true"'));
 assert.ok(fence>=0&&fence<body.indexOf('DELETE FROM computer_signed_proposals'));
 assert.ok(fence<body.indexOf('DELETE FROM computer_devices'));
});
