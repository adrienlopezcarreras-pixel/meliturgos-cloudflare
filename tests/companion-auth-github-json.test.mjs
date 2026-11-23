import test from 'node:test';
import assert from 'node:assert/strict';
import { readGitHubJson } from '../src/companion-auth/github-json.js';

test('reads a small application/json object', async () => {
  const value = await readGitHubJson(Response.json({ id: 325292704 }));
  assert.deepEqual(value, { id: 325292704 });
});

test('rejects non-JSON, malformed JSON, arrays and oversized bodies', async () => {
  assert.equal(await readGitHubJson(new Response('<html/>', {
    headers: { 'content-type': 'text/html' }
  })), null);
  assert.equal(await readGitHubJson(new Response('{', {
    headers: { 'content-type': 'application/json' }
  })), null);
  assert.equal(await readGitHubJson(Response.json([1, 2, 3])), null);
  assert.equal(await readGitHubJson(new Response('x'.repeat(32), {
    headers: { 'content-type': 'application/json' }
  }), 16), null);
});

test('rejects a response whose declared content length exceeds the limit', async () => {
  assert.equal(await readGitHubJson(new Response('{}', {
    headers: { 'content-type': 'application/json', 'content-length': '999' }
  }), 16), null);
});
