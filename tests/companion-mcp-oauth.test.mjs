import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyCompanionOAuthOwner, verifyCompanionCloudflareOAuthOwner, verifyConfiguredCompanionOAuthOwner } from '../src/devices/companion-mcp-oauth.js';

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

const cloudflareResource = 'https://meliturgos.adrien-lopezcarreras.workers.dev/mcp';
const cloudflareSubject = 'github%3A325292704';
const cloudflareIssuer = 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev';
const bindingEnv = (tokenData) => ({
  MCP_OAUTH_VALIDATION_MODE: 'service-binding',
  MCP_RESOURCE_URL: cloudflareResource,
  MCP_OAUTH_ISSUER: cloudflareIssuer,
  MCP_OAUTH_OWNER_SUB: cloudflareSubject,
  AUTH_SERVER: { validateToken: async (resource, token) => {
    assert.equal(resource, cloudflareResource);
    assert.equal(token, 'cf-valid-token');
    return tokenData;
  }}
});
const bindingRequest = (token='cf-valid-token') => new Request(cloudflareResource, {
  headers: { authorization: 'Bearer ' + token }
});

test('Cloudflare Service Binding accepts only owner token for exact MCP resource with status scope', async () => {
  const now = Math.floor(Date.now()/1000);
  const data={audience:cloudflareResource,userId:cloudflareSubject,expiresAt:now+120,scope:['companion:status']};
  const identity=await verifyCompanionCloudflareOAuthOwner(bindingRequest(),bindingEnv(data));
  assert.deepEqual(identity,{authenticated:true,owner:true,scopes:['companion:status']});
});

test('Cloudflare Service Binding preserves control scope only when explicitly granted', async () => {
  const now=Math.floor(Date.now()/1000);
  const data={audience:cloudflareResource,userId:cloudflareSubject,expiresAt:now+120,scope:['companion:status','companion:control']};
  const identity=await verifyCompanionCloudflareOAuthOwner(bindingRequest(),bindingEnv(data));
  assert.deepEqual(identity,{authenticated:true,owner:true,scopes:['companion:status','companion:control']});
});

test('Cloudflare Service Binding fails closed for wrong owner, resource, expiry or missing status scope', async () => {
  const now=Math.floor(Date.now()/1000);
  const valid={audience:cloudflareResource,userId:cloudflareSubject,expiresAt:now+120,scope:['companion:status']};
  for (const override of [
    {userId:'github%3A999999999'},
    {audience:'https://other.example/mcp'},
    {expiresAt:now},
    {expiresAt:now-1},
    {scope:['companion:control']},
    {scope:'companion:status'},
    {scope:['companion:status',42]}
  ]) {
    const identity=await verifyCompanionCloudflareOAuthOwner(bindingRequest(),bindingEnv({...valid,...override}));
    assert.deepEqual(identity,{authenticated:false,owner:false,scopes:[]});
  }
});

test('configured Service Binding mode does not fall back to legacy HTTP introspection', async () => {
  const original=globalThis.fetch;
  let fetched=false;
  try {
    globalThis.fetch=async()=>{fetched=true;throw new Error('legacy introspection must not run');};
    const env=bindingEnv(null);
    const identity=await verifyConfiguredCompanionOAuthOwner(bindingRequest(),env);
    assert.deepEqual(identity,{authenticated:false,owner:false,scopes:[]});
    assert.equal(fetched,false);
  } finally { globalThis.fetch=original; }
});

test('Cloudflare Service Binding rejects missing binding, malformed bearer and non-HTTPS resource', async () => {
  const now=Math.floor(Date.now()/1000);
  const data={audience:cloudflareResource,userId:cloudflareSubject,expiresAt:now+120,scope:['companion:status']};
  assert.deepEqual(await verifyCompanionCloudflareOAuthOwner(bindingRequest(),{...bindingEnv(data),AUTH_SERVER:undefined}),
    {authenticated:false,owner:false,scopes:[]});
  assert.deepEqual(await verifyCompanionCloudflareOAuthOwner(bindingRequest('bad token'),bindingEnv(data)),
    {authenticated:false,owner:false,scopes:[]});
  assert.deepEqual(await verifyCompanionCloudflareOAuthOwner(bindingRequest(),{...bindingEnv(data),MCP_RESOURCE_URL:'http://mel.test/mcp'}),
    {authenticated:false,owner:false,scopes:[]});
});

test('PowerShell OAuth requires an independent scope, production resource and explicit primary owner mapping', async()=>{
  const token={audience:cloudflareResource,userId:cloudflareSubject,expiresAt:Math.floor(Date.now()/1000)+120,scope:['companion:status','companion:powershell']};
  const config={COMPANION_MCP_POWERSHELL_ENABLED:'true',MELITURGOS_USER:'primary',MEL_PERMISSION_OWNER_ID:'owner-one',MCP_OAUTH_POWERSHELL_OWNER_SUB:cloudflareSubject,MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:'owner-one'};
  const yes=await verifyCompanionCloudflareOAuthOwner(bindingRequest(),{...bindingEnv(token),...config});
  assert.deepEqual(yes.powerShellPrincipal,{actor:'primary',owner:'owner-one'});
  assert.deepEqual(yes.scopes,['companion:status','companion:powershell']);
  for(const override of [{COMPANION_MCP_POWERSHELL_ENABLED:undefined},{COMPANION_MCP_POWERSHELL_ENABLED:'false'},{COMPANION_MCP_POWERSHELL_ENABLED:true},{MCP_OAUTH_POWERSHELL_OWNER_SUB:'other'},{MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:'owner-two'},{MEL_PERMISSION_OWNER_ID:'owner-two'},{MCP_OAUTH_POWERSHELL_BROKER_OWNER_ID:undefined},{MELITURGOS_USER:''}]){
    const no=await verifyCompanionCloudflareOAuthOwner(bindingRequest(),{...bindingEnv(token),...config,...override});
    assert.deepEqual(no,{authenticated:true,owner:true,scopes:['companion:status']});
  }
  const ordinary=await verifyCompanionCloudflareOAuthOwner(bindingRequest(),{...bindingEnv({...token,scope:['companion:status','companion:control']}),...config});
  assert.deepEqual(ordinary,{authenticated:true,owner:true,scopes:['companion:status','companion:control']});
  const preview='https://meliturgos-preview.adrien-lopezcarreras.workers.dev/mcp';
  const no=await verifyCompanionCloudflareOAuthOwner(new Request(preview,{headers:{authorization:'Bearer cf-valid-token'}}),{...bindingEnv(token),...config,MCP_RESOURCE_URL:preview,AUTH_SERVER:{validateToken:async()=>({...token,audience:preview})}});
  assert.deepEqual(no,{authenticated:true,owner:true,scopes:['companion:status']});
});

test('OAuth introspection rejects malformed optional temporal claims rather than treating them as absent', async () => {
  const original=globalThis.fetch,now=Math.floor(Date.now()/1000);
  try {
    for(const override of [{nbf:String(now+300)},{iat:String(now+300)},{iat:null},{nbf:[]},{iat:1.5}]){
      globalThis.fetch=async()=>Response.json({active:true,scope:'companion:status companion:control',
        sub:'owner-123',aud:'mel-companion',iss:'https://issuer.test/',exp:now+120,...override});
      assert.equal((await verifyCompanionOAuthOwner(request(),env)).authenticated,false);
    }
  } finally {globalThis.fetch=original;}
});

test('OAuth introspection rejects an oversized UTF-8 response within the character limit', async () => {
  const original=globalThis.fetch,now=Math.floor(Date.now()/1000);
  try {
    const data={active:true,scope:'companion:status',sub:'owner-123',aud:'mel-companion',
      iss:'https://issuer.test/',exp:now+120,extra:'é'.repeat(10000)};
    assert.ok(JSON.stringify(data).length<16384);
    assert.ok(new TextEncoder().encode(JSON.stringify(data)).length>16384);
    globalThis.fetch=async()=>Response.json(data);
    assert.equal((await verifyCompanionOAuthOwner(request(),env)).authenticated,false);
  } finally {globalThis.fetch=original;}
});

test('OAuth introspection aborts an oversized streaming response without reading the full body', async () => {
  const original=globalThis.fetch;
  let pulls=0,cancelled=false;
  try {
    globalThis.fetch=async()=>new Response(new ReadableStream({
      pull(c){pulls++;c.enqueue(new Uint8Array(8192));if(pulls===10)c.close();},
      cancel(){cancelled=true;}
    }),{headers:{'content-type':'application/json'}});
    assert.equal((await verifyCompanionOAuthOwner(request(),env)).authenticated,false);
    assert.ok(pulls<10);
    assert.equal(cancelled,true);
  } finally {globalThis.fetch=original;}
});
