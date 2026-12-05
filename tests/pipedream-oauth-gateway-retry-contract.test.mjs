import assert from 'node:assert/strict';
import { test } from 'node:test';
import { readFileSync } from 'node:fs';

// Contract regression: retries are restricted to the idempotent OAuth token
// request, never to Connect account listing or write operations.
const source = readFileSync(new URL('../src/api/connection-settings-api.js', import.meta.url), 'utf8');

test('Pipedream gateway retry is limited to the OAuth client credentials endpoint', () => {
  assert.match(source, /retryTokenGateway = url === 'https:\/\/api\.pipedream\.com\/v1\/oauth\/token'/);
  assert.match(source, /init\?\.method === 'POST'/);
  assert.match(source, /\[502, 503, 504\]\.includes\(response\.status\)/);
  assert.match(source, /retryTokenGateway \? 3 : 1/);
  assert.match(source, /init\?\.signal\?\.aborted/);
  assert.match(source, /response\.body\?\.cancel\?\.\(\)/);
});
