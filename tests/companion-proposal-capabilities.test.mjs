import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { webcrypto } from 'node:crypto';

// This is a fail-closed source contract, not an end-to-end Worker deployment test.
const source = readFileSync(new URL('../src/devices/computer-companion-api.js', import.meta.url), 'utf8');
const handler = source.slice(source.indexOf('export async function maybeHandleComputerApi('));

test('proposal capability route is handled only after device authentication', () => {
  const auth = handler.indexOf('const a=await authDevice(request,env);if(!a.ok)return a.response;');
  const capabilities = handler.indexOf('url.pathname===COMPUTER_ROUTES.proposalCapabilities');
  assert.ok(auth >= 0 && capabilities > auth, 'device bearer must be verified first');
});

test('capability preflight never advertises remote execution before implementation', () => {
  const start = handler.indexOf('url.pathname===COMPUTER_ROUTES.proposalCapabilities');
  assert.ok(start >= 0);
  const body = handler.slice(start, handler.indexOf('if(url.pathname===COMPUTER_ROUTES.controlState', start));
  assert.match(body, /proposals_enabled:false/);
  assert.match(body, /COMPANION_SIGNED_PROPOSAL_PROTOCOL_NOT_DEPLOYED/);
  for (const route of ['/key', '/next', '/control-state', '/receipt']) {
    assert.ok(body.includes('/api/computer/v1/proposals' + route));
  }
});

test('device key provisioning is authenticated and fails closed', () => {
  const auth = handler.indexOf('const a=await authDevice(request,env);if(!a.ok)return a.response;');
  const route = handler.indexOf('url.pathname===COMPUTER_ROUTES.proposalKey');
  assert.ok(route > auth);
  const start = source.indexOf('async function signedProposalDeviceKey(');
  const end = source.indexOf('export async function maybeHandleComputerApi(', start);
  assert.ok(start >= 0 && end > start);
  const body = source.slice(start,end);
  assert.match(body, /a\.device\.halted/);
  assert.match(body, /COMPANION_PROPOSAL_HMAC_SECRET/);
  assert.match(body, /secret\.length<32/);
  assert.match(body, /token_hash FROM computer_devices/);
  assert.match(body, /crypto\.subtle\.sign\("HMAC"/);
  assert.match(body, /key_scope:"single_device"/);
  assert.match(body, /COMPANION_PROPOSAL_SIGNING_NOT_CONFIGURED/);
});

test('device HMAC key is stable per device and refuses STOP or absent secret', async () => {
  const start = source.indexOf('async function signedProposalDeviceKey(');
  const end = source.indexOf('export async function maybeHandleComputerApi(', start);
  assert.ok(start >= 0 && end > start);
  const functionSource = source.slice(start, end);
  const json = (value, status=200) => ({status, value});
  const tokenHash = 'a'.repeat(64);
  const env = {
    COMPANION_PROPOSAL_HMAC_SECRET: 'test-secret-that-is-long-enough-for-hmac-derivation',
    DB: {prepare: () => ({bind: () => ({first: async () => ({token_hash:tokenHash})})})},
  };
  const derive = new Function('crypto','json',functionSource+';return signedProposalDeviceKey;')(webcrypto,json);
  const first = await derive(null,env,{device:{id:'device-1',halted:false}});
  const repeat = await derive(null,env,{device:{id:'device-1',halted:false}});
  const second = await derive(null,env,{device:{id:'device-2',halted:false}});
  assert.equal(first.status,200);
  assert.equal(first.value.schema,'vi.companion.device-key.v1');
  assert.match(first.value.key,/^[0-9a-f]{64}$/);
  assert.equal(first.value.key,repeat.value.key);
  assert.notEqual(first.value.key,second.value.key);
  assert.equal((await derive(null,env,{device:{id:'device-1',halted:true}})).status,409);
  assert.equal((await derive(null,{...env,COMPANION_PROPOSAL_HMAC_SECRET:undefined},{device:{id:'device-1',halted:false}})).status,503);
});

test('proposal polling and receipt endpoints cannot authorize unimplemented remote input', () => {
  const auth = handler.indexOf('const a=await authDevice(request,env);if(!a.ok)return a.response;');
  for (const route of ['proposalNext','proposalControlState','proposalReceipt']) {
    assert.ok(handler.indexOf('url.pathname===COMPUTER_ROUTES.'+route) > auth);
  }
  assert.match(source, /status:204/);
  assert.match(source, /permitted:false,code:"OWNER_HALT_OR_DISABLED"/);
  assert.match(handler, /deviceProposalReceipt\(request,env,a\)/);
  assert.match(source, /status:204,headers:\{"cache-control":"no-store"\}/);
});

test('key derivation matches WebCrypto HMAC reference with LF domain separation', async () => {
  const start = source.indexOf('async function signedProposalDeviceKey(');
  const end = source.indexOf('export async function maybeHandleComputerApi(', start);
  const json = (value, status=200) => ({status, value});
  const derive = new Function('crypto','json',source.slice(start,end)+';return signedProposalDeviceKey;')(webcrypto,json);
  const secret='this-is-a-long-random-looking-test-secret-123456789';
  const tokenHash='b'.repeat(64);
  const device='windows-session-1';
  const env={COMPANION_PROPOSAL_HMAC_SECRET:secret,DB:{prepare:()=>({bind:()=>({first:async()=>({token_hash:tokenHash})})})}};
  const result=await derive(null,env,{device:{id:device,halted:false}});
  const key=await webcrypto.subtle.importKey('raw',new TextEncoder().encode(secret),{name:'HMAC',hash:'SHA-256'},false,['sign']);
  const signed=await webcrypto.subtle.sign('HMAC',key,new TextEncoder().encode('vi.companion.device-key.v1\n'+device+'\n'+tokenHash));
  assert.equal(result.value.key,Buffer.from(signed).toString('hex'));
});

test('proposal submission requires owner authentication and explicit server opt-in', () => {
 const auth = source.slice(source.indexOf('async function ownerSubmitProposal('),source.indexOf('async function deviceNextProposal('));
 assert.match(auth,/requireAuth\(request,env\)/);
 assert.match(auth,/COMPANION_SIGNED_PROPOSALS_ENABLED/);
 assert.match(auth,/COMPANION_DEVICE_NOT_READY/);
 assert.match(auth,/remote_access_enabled/);
 assert.match(auth,/PENDING/);
 assert.match(auth,/windows\.input\.click/);
 assert.match(auth,/windows\.input\.key/);
 assert.doesNotMatch(auth,/pointer\.click/);
});
test('proposal claim is atomic and state requires claimed, unexpired and owner-enabled', () => {
 const claim=source.slice(source.indexOf('async function deviceNextProposal('),source.indexOf('async function deviceProposalState('));
 assert.match(claim,/status='PENDING'/);
 assert.match(claim,/SET status='CLAIMED'/);
 assert.match(claim,/changes\)!==1/);
 assert.match(claim,/proposalSign\(/);
 const state=source.slice(source.indexOf('async function deviceProposalState('),source.indexOf('export async function maybeHandleComputerApi('));
 assert.match(state,/row\?\.status==="CLAIMED"/);
 assert.match(state,/expires_at/);
 assert.match(state,/remote_access_enabled/);
});

test('proposal signing and provisioning derive the same key', async () => {
 const json=(value,status=200)=>({value,status});
 const derive=new Function('crypto','json',source.slice(source.indexOf('async function signedProposalDeviceKey('),source.indexOf('const PROPOSAL_SCHEMA='))+';return signedProposalDeviceKey;')(webcrypto,json);
 const getKey=new Function('crypto',source.slice(source.indexOf('async function proposalDeviceKey('),source.indexOf('async function proposalSign('))+';return proposalDeviceKey;')(webcrypto);
 const token_hash='c'.repeat(64), id='pc-123';
 const env={COMPANION_PROPOSAL_HMAC_SECRET:'this-is-a-long-and-secret-test-only-value',DB:{prepare:()=>({bind:()=>({first:async()=>({token_hash})})})}};
 const provisioned=await derive(null,env,{device:{id,halted:false}});
 const signed=await getKey(env,id);
 assert.equal(provisioned.value.key,Buffer.from(signed).toString('hex'));
});

test('owner STOP and revoke invalidate pending and already claimed signed proposals', () => {
 const stop=source.slice(source.indexOf('async function ownerHalt('),source.indexOf('const PC_CONTROL_ACTIONS='));
 assert.match(stop,/UPDATE computer_signed_proposals SET status='REVOKED'/);
 assert.match(stop,/status IN \('PENDING','CLAIMED','AUTHORIZED_ONCE'\)/);
 const revoke=source.slice(source.indexOf('async function ownerRevoke('),source.indexOf('async function asset('));
 assert.match(revoke,/DELETE FROM computer_signed_proposals WHERE device_id=\?/);
});

test('atomic claim and execution revalidation read persisted owner STOP state', () => {
 const claim=source.slice(source.indexOf('async function deviceNextProposal('),source.indexOf('async function deviceProposalState('));
 assert.match(claim,/EXISTS \(SELECT 1 FROM computer_devices WHERE id=\? AND halted=0\)/);
 const state=source.slice(source.indexOf('async function deviceProposalState('),source.indexOf('export async function maybeHandleComputerApi('));
 assert.match(state,/SELECT halted,metadata FROM computer_devices/);
 assert.match(state,/Number\(current\?\.halted\)===0/);
 assert.match(state,/settings\.remote_access_enabled===true/);
});

test('pre-input authorization is consumed exactly once', () => {
 const state=source.slice(source.indexOf('async function deviceProposalState('),source.indexOf('export async function maybeHandleComputerApi('));
 assert.match(state,/SET status='AUTHORIZED_ONCE'/);
 assert.match(state,/status='CLAIMED'/);
 assert.match(state,/Number\(used\?\.meta\?\.changes\)===1/);
 assert.match(state,/PROPOSAL_ALREADY_CONSUMED/);
});

test('native signed receipt v1 is verified before one-time acknowledgement', () => {
 const receipt=source.slice(source.indexOf('async function deviceProposalReceipt('),source.indexOf('async function deviceProposalState('));
 for (const expected of [
  'vi.companion.receipt.v1',
  'crypto.subtle.verify',
  'COMPANION_RECEIPT_BAD_SIGNATURE',
  'const prior=b.status==="completed"||b.status==="unverified"||b.status==="failed"',
  '?["AUTHORIZED_ONCE"]:["CLAIMED","AUTHORIZED_ONCE"]',
  'COMPANION_RECEIPT_REJECTED_OR_REPLAYED',
  'status:"acknowledged",request_id:b.request_id,executed:b.executed',
  '},202)'
 ]) assert.ok(receipt.includes(expected), 'receipt contract missing: '+expected);
});

test('execution receipts require one-use post-confirmation authorization', () => {
 const receipt=source.slice(source.indexOf('async function deviceProposalReceipt('),source.indexOf('async function deviceProposalState('));
 assert.ok(receipt.includes('const prior=b.status==="completed"||b.status==="unverified"||b.status==="failed"'));
 assert.ok(receipt.includes('?["AUTHORIZED_ONCE"]:["CLAIMED","AUTHORIZED_ONCE"]'));
 assert.ok(receipt.includes('...prior,a.device.id'));
});
