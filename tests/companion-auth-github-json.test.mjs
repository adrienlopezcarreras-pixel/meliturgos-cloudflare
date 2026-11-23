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

test('streams JSON across chunks without exceeding the configured byte limit', async () => {
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode('{"id":'));
      controller.enqueue(new TextEncoder().encode('325292704}'));
      controller.close();
    }
  });
  const response = new Response(stream, { headers: { 'content-type': 'application/json' } });
  assert.deepEqual(await readGitHubJson(response), { id: 325292704 });
});

test('cancels the body stream as soon as the byte limit is crossed', async () => {
  let cancelled = false;
  const stream = new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(9));
    },
    cancel() { cancelled = true; }
  });
  const response = new Response(stream, { headers: { 'content-type': 'application/json' } });
  assert.equal(await readGitHubJson(response, 8), null);
  assert.equal(cancelled, true);
});

test('rejects invalid limits and invalid UTF-8', async () => {
  assert.equal(await readGitHubJson(Response.json({ ok: true }), 0), null);
  const response = new Response(new Uint8Array([0xff, 0xfe]), {
    headers: { 'content-type': 'application/json' }
  });
  assert.equal(await readGitHubJson(response), null);
});

test('accepts GitHub REST vendor JSON used by GET /user', async () => {
  const response = new Response(JSON.stringify({ id: 325292704, login: 'owner' }), {
    headers: { 'content-type': 'application/vnd.github+json; charset=utf-8' }
  });
  assert.deepEqual(await readGitHubJson(response), { id: 325292704, login: 'owner' });
});
