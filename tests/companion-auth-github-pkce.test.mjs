import test from 'node:test';
import assert from 'node:assert/strict';
import { webcrypto } from 'node:crypto';
import { createGitHubPkcePair } from '../src/companion-auth/github-pkce.js';

test('PKCE uses a fresh high-entropy verifier and an S256 URL-safe challenge', async () => {
  const first = await createGitHubPkcePair(webcrypto);
  const second = await createGitHubPkcePair(webcrypto);
  assert.match(first.verifier, /^[A-Za-z0-9_-]{43}$/);
  assert.match(first.challenge, /^[A-Za-z0-9_-]{43}$/);
  assert.notEqual(first.verifier, second.verifier);
  assert.notEqual(first.challenge, second.challenge);
  const expected = Buffer.from(await webcrypto.subtle.digest(
    'SHA-256', Buffer.from(first.verifier)
  )).toString('base64url');
  assert.equal(first.challenge, expected);
});

test('PKCE generation fails if secure Web Crypto is unavailable', async () => {
  await assert.rejects(createGitHubPkcePair({}), /Web Crypto/);
});
