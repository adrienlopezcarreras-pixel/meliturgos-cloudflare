import test from 'node:test';
import assert from 'node:assert/strict';
import { isConfiguredGitHubOAuthClientId } from '../src/companion-auth/github-client-id.js';

test('accepts a plausible configured GitHub OAuth client ID', () => {
  assert.equal(isConfiguredGitHubOAuthClientId('Iv1.1234567890123456'), true);
});

test('rejects placeholders, missing values and malformed IDs', () => {
  for (const value of [
    'REPLACE_WITH_GITHUB_OAUTH_CLIENT_ID',
    'REPLACE_WITH_CLIENT_ID',
    '',
    undefined,
    null,
    'contains spaces',
    'short'
  ]) {
    assert.equal(isConfiguredGitHubOAuthClientId(value), false, String(value));
  }
});
