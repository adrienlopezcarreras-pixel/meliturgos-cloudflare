import test from 'node:test';
import assert from 'node:assert/strict';
import { githubLoginReady } from '../src/companion-auth/github-ready.js';

const ready = {
  GITHUB_OAUTH_ENABLED: 'true',
  GITHUB_OWNER_USER_ID: '123456',
  GITHUB_OAUTH_CLIENT_ID: 'Iv1.1234567890123456',
  GITHUB_OAUTH_CLIENT_SECRET: 'secret12345678901234567890',
  GITHUB_OAUTH_REDIRECT_URI: 'https://mel-companion-auth.adrien-lopezcarreras.workers.dev/github/callback'
};

test('owner sign-in requires every configuration field', () => {
  assert.equal(githubLoginReady(ready), true);
  for (const key of Object.keys(ready)) {
    const incomplete = { ...ready };
    delete incomplete[key];
    assert.equal(githubLoginReady(incomplete), false, key);
  }
});

  assert.equal(githubLoginReady({ ...ready, GITHUB_OAUTH_CLIENT_ID: 'Iv1.1234567890123456' }), true);
  assert.equal(githubLoginReady({ ...ready, GITHUB_OAUTH_CLIENT_ID: 'REPLACE_WITH_GITHUB_OAUTH_CLIENT_ID' }), false);

test('owner sign-in refuses disabled, wrong owner and redirected callback', () => {
  assert.equal(githubLoginReady({ ...ready, GITHUB_OAUTH_ENABLED: 'false' }), false);
  assert.equal(githubLoginReady({ ...ready, GITHUB_OWNER_USER_ID: 'not-a-number' }), false);
  assert.equal(githubLoginReady({ ...ready, GITHUB_OAUTH_REDIRECT_URI: 'https://example.com/callback' }), false);
  assert.equal(githubLoginReady(null), false);
});
