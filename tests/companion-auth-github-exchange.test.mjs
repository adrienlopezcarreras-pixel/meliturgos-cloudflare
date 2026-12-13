import test from 'node:test';
import assert from 'node:assert/strict';
import { exchangeGitHubCode } from '../src/companion-auth/github-exchange.js';

const env = {
  GITHUB_OAUTH_CLIENT_ID: 'Iv1.1234567890123456',
  GITHUB_OAUTH_CLIENT_SECRET: 'secret12345678901234567890',
  GITHUB_OAUTH_REDIRECT_URI: 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev/github/callback'
};
const code = 'abc12345testcode';
const verifier = 'v'.repeat(43);
const access = 'ghu_' + 'x'.repeat(36);

test('exchanges code using GitHub token endpoint without URL secret leakage', async () => {
  const result = await exchangeGitHubCode(code, verifier, env, async (url, options) => {
    assert.equal(url, 'https://github.com/login/oauth/access_token');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.body.get('client_secret'), env.GITHUB_OAUTH_CLIENT_SECRET);
    assert.equal(options.body.get('code_verifier'), verifier);
    return Response.json({ access_token: access, token_type: 'bearer' });
  });
  assert.equal(result, access);
});


test('exchange accepts a standard dotted GitHub OAuth client ID', async () => {
  assert.equal(await exchangeGitHubCode(code, verifier, { ...env, GITHUB_OAUTH_CLIENT_ID: 'Iv1.1234567890123456' }, async (_url, options) => {
    assert.equal(options.body.get('client_id'), 'Iv1.1234567890123456');
    return Response.json({ access_token: access, token_type: 'bearer' });
  }), access);
});

test('denies missing credentials, PKCE verifier, unexpected callback, bad response and transport failure', async () => {
  assert.equal(await exchangeGitHubCode(code, undefined, env, async () => { throw Error('should not call'); }), null);
  assert.equal(await exchangeGitHubCode(code, 'short', env, async () => { throw Error('should not call'); }), null);
  assert.equal(await exchangeGitHubCode(code, verifier, {}, async () => { throw Error('should not call'); }), null);
  assert.equal(await exchangeGitHubCode(code, verifier, { ...env, GITHUB_OAUTH_CLIENT_ID: 'REPLACE_WITH_GITHUB_OAUTH_CLIENT_ID' }, async () => { throw Error('should not call'); }), null);
  assert.equal(await exchangeGitHubCode(code, verifier, { ...env, GITHUB_OAUTH_REDIRECT_URI: 'https://evil.example/callback' }, async () => { throw Error('should not call'); }), null);
  assert.equal(await exchangeGitHubCode('invalid code', verifier, env, async () => { throw Error('should not call'); }), null);
  assert.equal(await exchangeGitHubCode(code, verifier, env, async () => Response.json({ error: 'bad_verification_code' })), null);
  assert.equal(await exchangeGitHubCode(code, verifier, env, async () => Response.json({ access_token: access, token_type: 'mac' })), null);
  assert.equal(await exchangeGitHubCode(code, verifier, env, async () => { throw Error('offline'); }), null);
});

test('logs only bounded reason labels and never upstream secrets or arbitrary errors', async (ctx) => {
  const logger = ctx.mock.method(console, 'warn', () => {});
  const privateValue = 'PRIVATE_FIXTURE_DO_NOT_LOG';
  for (const [response, expected] of [
    [() => Response.json({ error: 'incorrect_client_credentials', error_description: privateValue }), 'incorrect_client_credentials'],
    [() => Response.json({ error: privateValue, access_token: privateValue }), 'invalid_token_response'],
    [() => new Response(privateValue, { status: 502 }), 'upstream_http_502'],
    [() => new Response(privateValue, { headers: { 'content-type': 'text/plain' } }), 'invalid_upstream_json'],
    [() => { throw new Error(privateValue); }, 'transport_or_parse_failure']
  ]) {
    assert.equal(await exchangeGitHubCode(code, verifier, env, async () => response()), null);
    assert.deepEqual(logger.mock.calls.at(-1).arguments, ['companion_oauth_exchange', expected]);
  }
  assert.equal(await exchangeGitHubCode(code, undefined, env), null);
  assert.deepEqual(logger.mock.calls.at(-1).arguments, ['companion_oauth_exchange', 'invalid_local_configuration_or_input']);
  const before = logger.mock.callCount();
  assert.equal(await exchangeGitHubCode(code, verifier, env, async () => Response.json({ access_token: access, token_type: 'bearer' })), access);
  assert.equal(logger.mock.callCount(), before);
  const logs = JSON.stringify(logger.mock.calls.map(c => c.arguments));
  for (const value of [privateValue, code, verifier, env.GITHUB_OAUTH_CLIENT_SECRET, access]) assert.equal(logs.includes(value), false);
});


test('GitHub errors on non-2xx, contradictory tokens, non-string token types and timeout fail closed without retry', async ctx=>{
  const logger=ctx.mock.method(console,'warn',()=>{});
  let calls=0;
  for(const [fixture,reason] of [
    [()=>Response.json({error:'incorrect_client_credentials'},{status:401}),'incorrect_client_credentials'],
    [()=>Response.json({error:'bad_verification_code',token_type:'bearer',access_token:access}),'bad_verification_code'],
    [()=>Response.json({token_type:42,access_token:access}),'invalid_token_response'],
    [()=>{throw new DOMException('fixture','TimeoutError');},'upstream_timeout']
  ]){
    const before=calls;
    assert.equal(await exchangeGitHubCode(code,verifier,env,async(_url,options)=>{
      calls++;assert.equal(options.cache,'no-store');return fixture();
    }),null);
    assert.equal(calls,before+1);
    assert.deepEqual(logger.mock.calls.at(-1).arguments,['companion_oauth_exchange',reason]);
  }
});
