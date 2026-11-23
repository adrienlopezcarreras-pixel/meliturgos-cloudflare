import test from 'node:test';
import assert from 'node:assert/strict';
import { exchangeGitHubCode } from '../src/companion-auth/github-exchange.js';

const env = {
  GITHUB_OAUTH_CLIENT_ID: 'Iv1.1234567890123456',
  GITHUB_OAUTH_CLIENT_SECRET: 'secret12345678901234567890',
  GITHUB_OAUTH_REDIRECT_URI: 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev/github/callback'
};
const code = 'abc12345testcode';
const access = 'ghu_' + 'x'.repeat(36);

test('exchanges code using GitHub token endpoint without URL secret leakage', async () => {
  const result = await exchangeGitHubCode(code, env, async (url, options) => {
    assert.equal(url, 'https://github.com/login/oauth/access_token');
    assert.equal(options.method, 'POST');
    assert.equal(options.redirect, 'error');
    assert.equal(options.body.get('client_secret'), env.GITHUB_OAUTH_CLIENT_SECRET);
    return Response.json({ access_token: access, token_type: 'bearer' });
  });
  assert.equal(result, access);
});

  assert.equal(await exchangeGitHubCode(code, { ...env, GITHUB_OAUTH_CLIENT_ID: 'Iv1.1234567890123456' }, async (_url, options) => {
    assert.equal(options.body.get('client_id'), 'Iv1.1234567890123456');
    return Response.json({ access_token: access, token_type: 'bearer' });
  }), access);

test('denies missing credentials, unexpected callback, bad response and transport failure', async () => {
  assert.equal(await exchangeGitHubCode(code, {}, async () => { throw Error('should not call'); }), null);
  assert.equal(await exchangeGitHubCode(code, { ...env, GITHUB_OAUTH_REDIRECT_URI: 'https://evil.example/callback' }, async () => { throw Error('should not call'); }), null);
  assert.equal(await exchangeGitHubCode('invalid code', env, async () => { throw Error('should not call'); }), null);
  assert.equal(await exchangeGitHubCode(code, env, async () => Response.json({ error: 'bad_verification_code' })), null);
  assert.equal(await exchangeGitHubCode(code, env, async () => Response.json({ access_token: access, token_type: 'mac' })), null);
  assert.equal(await exchangeGitHubCode(code, env, async () => { throw Error('offline'); }), null);
});
