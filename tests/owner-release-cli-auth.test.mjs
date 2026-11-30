import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { assertOwnerLogin, OWNER_GITHUB_LOGIN } from '../src/evolution/owner-release-cli-auth.mjs';

test('only the configured repository owner identity is accepted', () => {
  assert.equal(assertOwnerLogin(OWNER_GITHUB_LOGIN), true);
});

test('another GitHub account cannot approve or revoke a local release plan', () => {
  for (const login of ['someone-else', '', null, undefined, 42]) {
    assert.throws(() => assertOwnerLogin(login), /GITHUB_OWNER_IDENTITY_MISMATCH/);
  }
});

test('owner CLI delegates approval, dispatch and reconciliation to the durable lifecycle service', () => {
  const cli = readFileSync(new URL('../scripts/mel-owner-companion-release.mjs', import.meta.url), 'utf8');
  assert.match(cli, /createOwnerReleaseService/);
  assert.match(cli, /createGhOwnerReleaseAdapters/);
  assert.match(cli, /service\.prepare\(/);
  assert.match(cli, /service\.approve\(/);
  assert.match(cli, /service\.submit\(/);
  assert.match(cli, /service\.revoke\(/);
  assert.match(cli, /service\.reconcile\(/);
  assert.doesNotMatch(cli, /gh\(\['workflow',\s*'run'/);
});
