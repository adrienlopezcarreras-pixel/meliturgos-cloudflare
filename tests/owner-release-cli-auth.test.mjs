import test from 'node:test';
import assert from 'node:assert/strict';
import { assertOwnerLogin, OWNER_GITHUB_LOGIN } from '../src/evolution/owner-release-cli-auth.mjs';

test('only the configured repository owner identity is accepted', () => {
  assert.equal(assertOwnerLogin(OWNER_GITHUB_LOGIN), true);
});

test('another GitHub account cannot approve or revoke a local release plan', () => {
  for (const login of ['someone-else', '', null, undefined, 42]) {
    assert.throws(() => assertOwnerLogin(login), /GITHUB_OWNER_IDENTITY_MISMATCH/);
  }
});
