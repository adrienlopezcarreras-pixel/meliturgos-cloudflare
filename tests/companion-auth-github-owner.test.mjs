import test from 'node:test';
import assert from 'node:assert/strict';
import { verifyGitHubOwner } from '../src/companion-auth/github-owner.js';

const env = { GITHUB_OWNER_USER_ID: '123456' };
const token = 'ghu_' + 'a'.repeat(36);
const reply = (id, status = 200) => new Response(JSON.stringify({ id }), {
  status, headers: { 'content-type': 'application/vnd.github+json; charset=utf-8' }
});

test('accepts only immutable GitHub owner ID', async () => {
  const calls = [];
  const result = await verifyGitHubOwner(token, env, async (url, options) => {
    calls.push({ url, options });
    return reply(123456);
  });
  assert.deepEqual(result, { userId: 'github%3A123456' });
  assert.equal(calls[0].url, 'https://api.github.com/user');
  assert.equal(calls[0].options.redirect, 'manual');
  assert.equal(calls[0].options.headers.Accept, 'application/vnd.github+json');
  assert.equal(calls[0].options.headers.Authorization, 'Bearer ' + token);
});

test('denies wrong account, missing configuration, malformed token and GitHub failures', async () => {
  assert.equal(await verifyGitHubOwner(token, env, async () => reply(123457)), null);
  assert.equal(await verifyGitHubOwner(token, {}, async () => reply(123456)), null);
  assert.equal(await verifyGitHubOwner('bad token', env, async () => reply(123456)), null);
  assert.equal(await verifyGitHubOwner(token, env, async () => reply(123456, 401)), null);
  assert.equal(await verifyGitHubOwner(token, env, async () => { throw Error('offline'); }), null);
  assert.equal(await verifyGitHubOwner(token, env, async () => new Response('<html>oops</html>', {
    headers: { 'content-type': 'text/html' }
  })), null);
});
