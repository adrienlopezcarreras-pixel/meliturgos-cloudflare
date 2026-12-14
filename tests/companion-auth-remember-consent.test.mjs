import test from 'node:test';
import assert from 'node:assert/strict';
import { hasMatchingGrant, rememberConsentOptions } from '../src/companion-auth/remember-consent.js';

const request = {
  clientId: 'https://chatgpt.com/oauth/client.json',
  redirectUri: 'https://chatgpt.com/callback',
  resource: 'https://mel.example/mcp',
  scope: ['companion:status', 'companion:control']
};
const grant = { ...request, id: 'first' };
const api = (...items) => ({ listUserGrants: async () => ({ items }) });

test('renewal requires the same active grant and sufficient scopes', async () => {
  assert.equal(await hasMatchingGrant(api(grant), request, 'owner', grant.id), grant);
  assert.equal(await hasMatchingGrant(api(), request, 'owner', grant.id), undefined);
  assert.equal(await hasMatchingGrant(api(grant), request, 'owner', 'revoked'), undefined);
  for (const change of [
    { clientId: 'another-client' },
    { redirectUri: 'https://chatgpt.com/other' },
    { resource: 'https://preview.example/mcp' },
    { scope: ['companion:status'] },
    { expiresAt: 1 }
  ]) {
    assert.equal(await hasMatchingGrant(api({ ...grant, ...change }), request, 'owner'), undefined);
  }
});

test('old Companion grants cannot silently renew the additional MEL capability scope', async () => {
  const priorGrant = { ...grant };
  const melRequest = { ...request, scope: [...request.scope, 'mel:capabilities'] };
  assert.equal(await hasMatchingGrant(api(priorGrant), melRequest, 'owner'), undefined);
  const explicitlyConsented = { ...priorGrant, scope: [...priorGrant.scope, 'mel:capabilities'] };
  assert.equal(await hasMatchingGrant(api(explicitlyConsented), melRequest, 'owner'), explicitlyConsented);
});

test('remembered consent uses an owner-bound key that changes with the OAuth secret', async () => {
  const env = { GITHUB_OWNER_USER_ID: '123', GITHUB_OAUTH_CLIENT_SECRET: 'test-secret-one' };
  const options = await rememberConsentOptions(env);
  assert.equal(options.subject, 'github%3A123');
  assert.match(options.secret, /^[0-9a-f]{64}$/);
  assert.deepEqual(await rememberConsentOptions(env), options);
  assert.notEqual((await rememberConsentOptions({ ...env, GITHUB_OAUTH_CLIENT_SECRET: 'test-secret-two' })).secret, options.secret);
});
