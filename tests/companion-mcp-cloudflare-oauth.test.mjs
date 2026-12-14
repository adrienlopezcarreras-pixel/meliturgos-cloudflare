import { readFileSync } from 'node:fs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyConfiguredCompanionOAuthOwner } from '../src/devices/companion-mcp-oauth.js';
import { companionMcpProtectedResourceMetadata } from '../src/devices/companion-mcp-metadata.js';

const resource = 'https://mel.example/mcp';
const req = new Request(resource, { headers: { authorization: 'Bearer sample-token' } });
const base = {
  MCP_OAUTH_VALIDATION_MODE: 'service-binding',
  MCP_RESOURCE_URL: resource,
  MCP_OAUTH_OWNER_SUB: 'owner-1',
  MCP_OAUTH_ISSUER: 'https://auth.example/',
};
const good = { audience: resource, userId: 'owner-1', expiresAt: Math.floor(Date.now()/1000)+300, scope: ['companion:status','companion:control','mel:capabilities'] };
const makeEnv = (token = good) => ({ ...base, AUTH_SERVER: { validateToken: async (aud, value) => {
  assert.equal(aud, resource);
  assert.equal(value, 'sample-token');
  return token;
} } });

test('binding verifier accepts resource-bound owner status and control scopes', async () => {
  assert.deepEqual(await verifyConfiguredCompanionOAuthOwner(req, makeEnv()), {
    authenticated: true, owner: true, scopes: ['companion:status','companion:control','mel:capabilities']
  });
});

test('MEL CapabilityBus scope is preserved only as an explicit owner OAuth scope', async () => {
  const identity = await verifyConfiguredCompanionOAuthOwner(req, makeEnv({
    ...good, scope: ['companion:status', 'mel:capabilities']
  }));
  assert.deepEqual(identity, {
    authenticated: true, owner: true, scopes: ['companion:status', 'mel:capabilities']
  });
  const denied = await verifyConfiguredCompanionOAuthOwner(req, makeEnv({
    ...good, scope: ['mel:capabilities']
  }));
  assert.equal(denied.authenticated, false, 'the existing mandatory status scope remains required');
});

test('service binding receives a Cloudflare opaque token with an encoded owner ID', async () => {
  const userId = 'github%3A325292704';
  const token = userId + ':grant-123:secret_456';
  const request = new Request(resource, { headers: { authorization: 'Bearer ' + token } });
  const env = { ...base, MCP_OAUTH_OWNER_SUB: userId, AUTH_SERVER: {
    validateToken: async (audience, opaqueToken) => {
      assert.equal(audience, resource);
      assert.equal(opaqueToken, token);
      return { ...good, userId, scope: ['companion:status'] };
    }
  } };
  const identity = await verifyConfiguredCompanionOAuthOwner(request, env);
  assert.deepEqual(identity, { authenticated: true, owner: true, scopes: ['companion:status'] });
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

test('status-only authorization never grants native control', async () => {
  const identity = await verifyConfiguredCompanionOAuthOwner(req, makeEnv({
    ...good, scope: ['companion:status']
  }));
  assert.deepEqual(identity, {
    authenticated: true, owner: true, scopes: ['companion:status']
  });
  assert.equal(identity.scopes.includes('companion:control'), false);
});

test('service binding denies missing bearer, invalid issuer config and wrong resource URL', async () => {
  const noBearer = new Request(resource);
  assert.equal((await verifyConfiguredCompanionOAuthOwner(noBearer, makeEnv())).authenticated, false);
  assert.equal((await verifyConfiguredCompanionOAuthOwner(req, {
    ...makeEnv(), MCP_OAUTH_ISSUER: 'http://auth.example/'
  })).authenticated, false);
  assert.equal((await verifyConfiguredCompanionOAuthOwner(req, {
    ...makeEnv(), MCP_RESOURCE_URL: 'https://mel.example/other'
  })).authenticated, false);
});

test('MEL Worker binds OAuth validation privately to the dedicated auth Worker', () => {
  const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  assert.ok(config.services.some(binding =>
    binding.binding === 'AUTH_SERVER' && binding.service === 'mel-companion-auth'));
  // Keep the new OAuth/MCP route closed while preserving the existing
  // production native signed-proposal release policy from main.
  assert.equal(config.vars?.COMPANION_MCP_HTTP_ENABLED, 'true');
  assert.equal(config.vars?.MEL_CAPABILITY_MCP_ENABLED, 'false');
  assert.equal(config.vars?.COMPANION_MCP_DESKTOP_ENABLED, 'false');
  assert.equal(config.vars?.COMPANION_SIGNED_PROPOSALS_ENABLED, 'true');
  assert.equal(config.vars?.MCP_RESOURCE_URL, 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp');
  assert.equal(config.vars?.MCP_OAUTH_ISSUER, 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev');
  assert.equal(config.vars?.MCP_OAUTH_OWNER_SUB, 'github%3A325292704');
  assert.equal(config.vars?.MCP_OAUTH_VALIDATION_MODE, 'service-binding');
});

test('preview environment keeps private auth binding and both control features disabled', () => {
  const config = JSON.parse(readFileSync(new URL('../wrangler.jsonc', import.meta.url), 'utf8'));
  const preview = config.env.preview;
  assert.ok(preview.services.some(binding =>
    binding.binding === 'AUTH_SERVER' && binding.service === 'mel-companion-auth'));
  assert.equal(preview.vars.MCP_RESOURCE_URL, 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp');
  assert.equal(preview.vars.MCP_OAUTH_ISSUER, 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev');
  assert.equal(preview.vars.MCP_OAUTH_OWNER_SUB, 'github%3A325292704');
  assert.equal(preview.vars.MCP_OAUTH_VALIDATION_MODE, 'service-binding');
  assert.equal(preview.vars.COMPANION_MCP_HTTP_ENABLED, 'false');
  assert.equal(preview.vars.MEL_CAPABILITY_MCP_ENABLED, 'false');
  assert.equal(preview.vars.COMPANION_SIGNED_PROPOSALS_ENABLED, 'false');
});

test('refresh token scope is not advertised as a resource permission', async () => {
  const response = companionMcpProtectedResourceMetadata({
    MCP_RESOURCE_URL: resource,
    MCP_OAUTH_ISSUER: 'https://auth.example/'
  });
  const metadata = await response.json();
  assert.equal(response.status, 200);
  assert.deepEqual(metadata.scopes_supported, ['companion:status', 'companion:control']);
  assert.equal(metadata.scopes_supported.includes('offline_access'), false);
});


test('PowerShell discovery and token admission share strict configuration, without treating discovery as consent', async () => {
  const resource = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
  const subject = 'github%3A325292704';
  const scope = 'companion:powershell';
  const request = new Request(resource, {headers:{authorization:'Bearer sample-token'}});
  const token = {audience:resource,userId:subject,expiresAt:Math.floor(Date.now()/1000)+300,scope:['companion:status',scope]};
  let calls = 0;
  const env = {
    MCP_RESOURCE_URL:resource, MCP_OAUTH_ISSUER:'https://mel-companion-auth.adrien-lopezcarreras.workers.dev',
    MCP_OAUTH_VALIDATION_MODE:'service-binding', COMPANION_MCP_POWERSHELL_ENABLED:'true',
    MCP_OAUTH_OWNER_SUB:subject,MCP_OAUTH_POWERSHELL_OWNER_SUB:subject,
    MELITURGOS_USER:'primary', MEL_PERMISSION_OWNER_ID:'owner-one',
    MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:'owner-one',
    AUTH_SERVER:{validateToken:async()=>{calls++;return token;}}
  };
  const discover = async config => (await companionMcpProtectedResourceMetadata(config).json()).scopes_supported;
  assert.ok((await discover(env)).includes(scope));
  assert.equal(calls,0,'public discovery must not call token validation');
  assert.deepEqual((await verifyConfiguredCompanionOAuthOwner(request,env)).powerShellPrincipal,{actor:'primary',owner:'owner-one'});
  assert.equal(calls,1);
  for(const override of [
    {AUTH_SERVER:undefined},{AUTH_SERVER:{}},
    {MCP_OAUTH_VALIDATION_MODE:'introspection'},
    {COMPANION_MCP_POWERSHELL_ENABLED:true},
    {COMPANION_MCP_POWERSHELL_ENABLED:'false'},
    {MELITURGOS_USER:' primary'},
    {MELITURGOS_USER:'x'.repeat(81)},
    {MEL_PERMISSION_OWNER_ID:'owner\none',MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:'owner\none'},
    {MEL_PERMISSION_OWNER_ID:42,MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:42},
    {MCP_OAUTH_OWNER_SUB:' ',MCP_OAUTH_POWERSHELL_OWNER_SUB:' '},
    {MCP_OAUTH_POWERSHELL_OWNER_SUB:'different'},
    {MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:'different'},
    {MCP_RESOURCE_URL:'https://meliturgos-preview.adrien-lopezcarreras.workers.dev/mcp'}
  ]){
    const changed={...env,...override};
    assert.deepEqual(await discover(changed),['companion:status','companion:control']);
    const identity=await verifyConfiguredCompanionOAuthOwner(request,changed);
    assert.ok(!identity.scopes?.includes(scope));
    assert.equal(identity.powerShellPrincipal,undefined);
  }
  const ordinary={...env,AUTH_SERVER:{validateToken:async()=>({...token,scope:['companion:status','companion:control']})}};
  assert.ok((await discover(ordinary)).includes(scope));
  assert.deepEqual(await verifyConfiguredCompanionOAuthOwner(request,ordinary),{authenticated:true,owner:true,scopes:['companion:status','companion:control']});
  const expired={...env,AUTH_SERVER:{validateToken:async()=>({...token,expiresAt:0})}};
  assert.equal((await verifyConfiguredCompanionOAuthOwner(request,expired)).authenticated,false);
});
