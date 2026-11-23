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
