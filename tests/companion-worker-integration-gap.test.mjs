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
 const start=worker.indexOf('async function deviceProposalPoll(');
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
