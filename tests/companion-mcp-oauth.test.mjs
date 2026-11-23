import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyCompanionOAuthOwner } from '../src/devices/companion-mcp-oauth.js';

const env = {
  MCP_OAUTH_INTROSPECTION_URL: 'https://issuer.test/introspect',
  MCP_OAUTH_CLIENT_ID: 'mel-mcp',
  MCP_OAUTH_CLIENT_SECRET: 'private-secret',
  MCP_OAUTH_OWNER_SUB: 'owner-123',
  MCP_OAUTH_AUDIENCE: 'mel-companion',
  MCP_OAUTH_ISSUER: 'https://issuer.test/'
};
const request = (token = 'valid') => new Request('https://mel.test/mcp', {
  headers: { authorization: 'Bearer ' + token }
});

test('OAuth MCP denies missing config and malformed bearer tokens', async () => {
  assert.equal((await verifyCompanionOAuthOwner(request(), {})).authenticated, false);
  assert.equal((await verifyCompanionOAuthOwner(new Request('https://mel.test/mcp'), env)).authenticated, false);
  assert.equal((await verifyCompanionOAuthOwner(request('bad token'), env)).authenticated, false);
});

test('OAuth MCP denies insecure introspection URL', async () => {
  assert.equal((await verifyCompanionOAuthOwner(request(), {
    ...env, MCP_OAUTH_INTROSPECTION_URL: 'http://issuer.test/introspect'
  })).authenticated, false);
});

test('OAuth MCP verifies active, owner, issuer, audience and expiration', async () => {
  const original = globalThis.fetch;
  const now = Math.floor(Date.now() / 1000);
  try {
    globalThis.fetch = async (_url, options) => {
      assert.equal(options.redirect, 'error');
      assert.match(options.headers.authorization, /^Basic /);
      assert.ok(!options.body.toString().includes('private-secret'));
      return Response.json({
        active: true, scope: 'companion:status', sub: 'owner-123', aud: ['mel-companion'],
        iss: 'https://issuer.test/', exp: now + 120
      });
    };
    assert.deepEqual(await verifyCompanionOAuthOwner(request(), env),
      { authenticated: true, owner: true, scopes: ['companion:status'] });
  } finally { globalThis.fetch = original; }
});

test('OAuth MCP rejects inactive, expired and cross-owner tokens', async () => {
  const original = globalThis.fetch;
  const now = Math.floor(Date.now() / 1000);
  try {
    for (const override of [
      { active: false }, { exp: now - 1 }, { sub: 'another-user' },
      { aud: 'other-resource' }, { iss: 'https://evil.test/' },
      { scope: 'other:scope' }
    ]) {
      globalThis.fetch = async () => Response.json({
        active: true, scope: 'companion:status', sub: 'owner-123', aud: 'mel-companion',
        iss: 'https://issuer.test/', exp: now + 120, ...override
      });
      assert.equal((await verifyCompanionOAuthOwner(request(), env)).authenticated, false);
    }
  } finally { globalThis.fetch = original; }
});

test('OAuth MCP encodes special characters in Basic credentials', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async (_url, options) => {
      const decoded = atob(options.headers.authorization.slice(6));
      assert.equal(decoded, 'client%3Aname:secret%2Bvalue');
      return Response.json({
        active: true, scope: 'companion:status', sub: 'owner-123', aud: 'mel-companion',
        iss: 'https://issuer.test/', exp: Math.floor(Date.now() / 1000) + 60
      });
    };
    const identity = await verifyCompanionOAuthOwner(request(), {
      ...env, MCP_OAUTH_CLIENT_ID: 'client:name',
      MCP_OAUTH_CLIENT_SECRET: 'secret+value'
    });
    assert.equal(identity.authenticated, true);
  } finally { globalThis.fetch = original; }
});

test('OAuth MCP refuses non-JSON introspection responses', async () => {
  const original = globalThis.fetch;
  try {
    globalThis.fetch = async () => new Response('active=true', {
      headers: { 'content-type': 'text/plain' }
    });
    assert.equal((await verifyCompanionOAuthOwner(request(), env)).authenticated, false);
  } finally { globalThis.fetch = original; }
});

test('OAuth MCP preserves control scope only when status scope and owner checks pass', async () => {
  const original = globalThis.fetch;
  const now = Math.floor(Date.now() / 1000);
  try {
    for (const [scope, sub, expected] of [
      ['companion:status companion:control', 'owner-123', ['companion:status', 'companion:control']],
      ['companion:control', 'owner-123', []],
      ['companion:status companion:control', 'other-owner', []]
    ]) {
      globalThis.fetch = async () => Response.json({
        active: true, scope, sub, aud: 'mel-companion',
        iss: 'https://issuer.test/', exp: now + 120
      });
      const identity = await verifyCompanionOAuthOwner(request(), env);
      assert.deepEqual(identity.scopes || [], expected);
      assert.equal(identity.authenticated, expected.length > 0);
    }
  } finally { globalThis.fetch = original; }
});

test('OAuth MCP rejects future-issued and not-yet-valid tokens', async () => {
  const original = globalThis.fetch;
  const now = Math.floor(Date.now() / 1000);
  try {
    for (const override of [
      { nbf: now + 300 },
      { iat: now + 300 },
      { exp: now },
      { exp: 'not-a-timestamp' }
    ]) {
      globalThis.fetch = async () => Response.json({
        active: true, scope: 'companion:status companion:control',
        sub: 'owner-123', aud: 'mel-companion',
        iss: 'https://issuer.test/', exp: now + 120, ...override
      });
      const identity = await verifyCompanionOAuthOwner(request(), env);
      assert.equal(identity.authenticated, false);
      assert.deepEqual(identity.scopes || [], []);
    }
  } finally { globalThis.fetch = original; }
});
