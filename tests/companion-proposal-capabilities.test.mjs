import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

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
