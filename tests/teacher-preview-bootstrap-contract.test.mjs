import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { teacherOAuthConfig, teacherAuthorizationAllowed } from '../src/companion-auth/teacher-review-oauth.js';
import { githubLoginReady } from '../src/companion-auth/github-ready.js';
import { githubCallbackUrl } from '../src/companion-auth/github-callback.js';

const cfg = JSON.parse(readFileSync(new URL('../wrangler.teacher-preview-auth.jsonc', import.meta.url), 'utf8'));
const env = cfg.vars;

test('Teacher Preview bootstrap uses dedicated resource and KV with no production binding', () => {
  assert.equal(cfg.name, 'mel-teacher-preview-auth');
  assert.equal(cfg.main, 'src/companion-auth/index.js');
  assert.deepEqual(cfg.kv_namespaces, [{ binding: 'OAUTH_KV', id: 'dae29daf8fb3491a91d4a82f052c7bba' }]);
  assert.equal(env.MCP_OAUTH_ISSUER, 'https://mel-teacher-preview-auth.adrien-lopezcarreras.workers.dev');
  assert.equal(env.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE, 'https://mel-teacher-preview-relay.adrien-lopezcarreras.workers.dev/mcp/teacher');
  assert.equal(env.MCP_RESOURCE_URL, env.MEL_COMPANION_TEACHER_OAUTH_AUDIENCE);
  assert.equal(githubCallbackUrl(env), env.MCP_OAUTH_ISSUER + '/github/callback');
  for (const field of ['services', 'd1_databases', 'r2_buckets', 'durable_objects', 'triggers', 'routes', 'env']) {
    assert.equal(cfg[field], undefined, field);
  }
  assert.deepEqual(cfg.secrets.required, ['GITHUB_OAUTH_CLIENT_SECRET']);
  assert.ok(!Object.hasOwn(env, 'GITHUB_OAUTH_CLIENT_SECRET'));
});

test('missing exact ChatGPT client and disabled upstream fail closed', () => {
  assert.equal(env.MEL_TEACHER_OAUTH_ONLY, 'true');
  assert.equal(env.MCP_OAUTH_ISOLATED, 'true');
  assert.equal(env.MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID, '');
  assert.equal(env.GITHUB_OAUTH_ENABLED, 'false');
  assert.equal(teacherOAuthConfig(env), null);
  assert.equal(githubLoginReady(env), false);
  assert.equal(teacherAuthorizationAllowed(env, { resource: env.MCP_RESOURCE_URL, clientId: 'https://fixture.invalid/client.json', scope: ['mel:teacher:review'] }), false);
  for (const field of ['COMPANION_MCP_POWERSHELL_ENABLED', 'MEL_CAPABILITY_MCP_ENABLED', 'MEL_CAPABILITY_MCP_OAUTH_ENABLED']) assert.equal(env[field], 'false');
});

test('a configured fixture client is tied to exact audience and teacher-only scope', () => {
  const clientId = 'https://fixture.invalid/client.json';
  const e = { ...env, MEL_COMPANION_TEACHER_OAUTH_CLIENT_ID: clientId };
  const expected = { resource: env.MCP_RESOURCE_URL, clientId, scope: ['mel:teacher:review', 'offline_access'] };
  assert.ok(teacherOAuthConfig(e));
  assert.equal(teacherAuthorizationAllowed(e, expected), true);
  assert.equal(teacherAuthorizationAllowed(e, { ...expected, clientId: 'other' }), false);
  assert.equal(teacherAuthorizationAllowed(e, { ...expected, resource: env.MCP_OAUTH_ISSUER }), false);
  assert.equal(teacherAuthorizationAllowed(e, { ...expected, scope: [...expected.scope, 'companion:control'] }), false);
  assert.equal(githubLoginReady(e), false);
});
