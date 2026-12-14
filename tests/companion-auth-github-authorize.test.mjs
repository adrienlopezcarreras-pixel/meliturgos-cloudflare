import test from 'node:test';
import assert from 'node:assert/strict';
import { githubAuthorizationUrl } from '../src/companion-auth/github-authorize.js';

const env = {
  GITHUB_OAUTH_CLIENT_ID: 'Iv1.1234567890123456',
  GITHUB_OAUTH_REDIRECT_URI: 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev/github/callback'
};
const state = 'a'.repeat(48);
const challenge = 'b'.repeat(43);

test('GitHub authorization URL preserves server-generated state and exact callback', () => {
  const url = new URL(githubAuthorizationUrl(state, challenge, env));
  assert.equal(url.origin, 'https://github.com');
  assert.equal(url.pathname, '/login/oauth/authorize');
  assert.equal(url.searchParams.get('state'), state);
  assert.equal(url.searchParams.get('redirect_uri'), env.GITHUB_OAUTH_REDIRECT_URI);
  assert.equal(url.searchParams.has('scope'), false);
  assert.equal(url.searchParams.get('code_challenge'), challenge);
  assert.equal(url.searchParams.get('code_challenge_method'), 'S256');
  assert.equal(url.searchParams.get('allow_signup'), 'false');
  assert.equal(url.searchParams.has('code_verifier'), false);
  assert.equal(url.searchParams.has('client_secret'), false);
});

test('GitHub authorization URL accepts a standard dotted client ID', () => {
  assert.equal(new URL(githubAuthorizationUrl(state, challenge, { ...env, GITHUB_OAUTH_CLIENT_ID: 'Iv1.1234567890123456' })).searchParams.get('client_id'), 'Iv1.1234567890123456');
});

test('GitHub authorization URL fails closed for invalid state and callback', () => {
  assert.equal(githubAuthorizationUrl('short', challenge, env), null);
  assert.equal(githubAuthorizationUrl(state, 'invalid', env), null);
  assert.equal(githubAuthorizationUrl(state, challenge, { ...env, GITHUB_OAUTH_REDIRECT_URI: 'https://evil.test' }), null);
  assert.equal(githubAuthorizationUrl(state, challenge, {}), null);
  assert.equal(githubAuthorizationUrl(state, challenge, { ...env, GITHUB_OAUTH_CLIENT_ID: 'REPLACE_WITH_GITHUB_OAUTH_CLIENT_ID' }), null);
});

test('GitHub authorization URL uses a preview callback only with the preview issuer', () => {
  const issuer = 'https://mel-companion-auth-preview.adrien-lopezcarreras.workers.dev';
  const callback = issuer + '/github/callback';
  const url = new URL(githubAuthorizationUrl(state, challenge, {
    ...env, MCP_OAUTH_ISSUER: issuer, GITHUB_OAUTH_REDIRECT_URI: callback
  }));
  assert.equal(url.searchParams.get('redirect_uri'), callback);
  assert.equal(githubAuthorizationUrl(state, challenge, {
    ...env, MCP_OAUTH_ISSUER: issuer
  }), null);
  assert.equal(githubAuthorizationUrl(state, challenge, {
    ...env, MCP_OAUTH_ISSUER: issuer,
    GITHUB_OAUTH_REDIRECT_URI: env.GITHUB_OAUTH_REDIRECT_URI
  }), null);
});
