import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyConfiguredCompanionOAuthOwner } from '../src/devices/companion-mcp-oauth.js';

const resource = 'https://mel.example/mcp';
const req = new Request(resource, { headers: { authorization: 'Bearer sample-token' } });
const base = {
  MCP_OAUTH_VALIDATION_MODE: 'service-binding',
  MCP_RESOURCE_URL: resource,
  MCP_OAUTH_OWNER_SUB: 'owner-1',
  MCP_OAUTH_ISSUER: 'https://auth.example/',
};
const good = { audience: resource, userId: 'owner-1', expiresAt: Math.floor(Date.now()/1000)+300, scope: ['companion:status','companion:control'] };
const makeEnv = (token = good) => ({ ...base, AUTH_SERVER: { validateToken: async (aud, value) => {
  assert.equal(aud, resource);
  assert.equal(value, 'sample-token');
  return token;
} } });

test('binding verifier accepts resource-bound owner status and control scopes', async () => {
  assert.deepEqual(await verifyConfiguredCompanionOAuthOwner(req, makeEnv()), {
    authenticated: true, owner: true, scopes: ['companion:status','companion:control']
  });
});

test('binding verifier denies invalid identity, audience, expiration and scope', async () => {
  for (const token of [
    null, { ...good, audience: 'https://other.example/mcp' },
    { ...good, userId: 'other-owner' }, { ...good, expiresAt: 0 },
    { ...good, expiresAt: 'never' }, { ...good, scope: ['companion:control'] },
    { ...good, scope: 'companion:status' }
  ]) {
    assert.equal((await verifyConfiguredCompanionOAuthOwner(req, makeEnv(token))).authenticated, false);
  }
});

test('binding verifier denies absent configuration and unavailable authorization server', async () => {
  assert.equal((await verifyConfiguredCompanionOAuthOwner(req, { ...base })).authenticated, false);
  assert.equal((await verifyConfiguredCompanionOAuthOwner(req, { ...makeEnv(), MCP_OAUTH_VALIDATION_MODE: undefined })).authenticated, false);
  assert.equal((await verifyConfiguredCompanionOAuthOwner(req, {
    ...base, AUTH_SERVER: { validateToken: async () => { throw new Error('offline'); } }
  })).authenticated, false);
});

test('binding verifier never silently falls back to HTTP introspection', async () => {
  const original = globalThis.fetch;
  globalThis.fetch = async () => { throw new Error('unexpected fetch'); };
  try {
    assert.equal((await verifyConfiguredCompanionOAuthOwner(req, {
      ...makeEnv(null), MCP_OAUTH_INTROSPECTION_URL: 'https://issuer.example/introspect'
    })).authenticated, false);
  } finally { globalThis.fetch = original; }
});
