#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';

import { evaluateCouncilReleaseProof, sanitizeCouncilHttpFailureDetails } from '../src/models/model-council-evidence.js';
export { evaluateCouncilReleaseProof } from '../src/models/model-council-evidence.js';

const HTTP_FAILURE_CODES = new Set([
  'AI_BINDING_MISSING',
  'CAPABILITY_UNAVAILABLE',
  'COUNCIL_PROVIDER_POOL_UNAVAILABLE',
  'COUNCIL_NO_ELIGIBLE_PROVIDER',
  'COUNCIL_ALL_PROVIDERS_FAILED',
  'COUNCIL_SYNTHESIS_FAILED',
  'COUNCIL_REQUEST_REQUIRED',
  'SCHEDULER_ABORTED',
  'RELEASE_SMOKE_CAPABILITY_DENIED',
]);

// Error bodies are untrusted; emit only a known internal code, never arbitrary
// provider messages, identifiers, prompts, headers, or response text.
export function classifyCouncilHttpFailure(body) {
  const candidates = [body?.code, body?.error?.code, body?.result?.code,
    body?.result?.error?.code, body?.error_code, body?.error];
  const code = candidates.find(value => typeof value === 'string' && HTTP_FAILURE_CODES.has(value));
  return { ok: false, code: 'MEL_COUNCIL_02_HTTP_FAILURE', diagnostic_code: code || 'UNAVAILABLE', ...sanitizeCouncilHttpFailureDetails(body, code) };
}

export async function checkCouncilReleaseFile(path) {
  const body = JSON.parse(await readFile(path, 'utf8'));
  const result = evaluateCouncilReleaseProof(body);
  const writer = result.ok ? console.log : console.error;
  writer(JSON.stringify(result));
  if (!result.ok) process.exitCode = 1;
  return result;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const checking = process.argv[3] === '--http-failure'
    ? (async () => {
      let body = null;
      try { body = JSON.parse(await readFile(process.argv[2], 'utf8')); } catch {}
      console.error(JSON.stringify(classifyCouncilHttpFailure(body)));
      process.exitCode = 1;
    })()
    : checkCouncilReleaseFile(process.argv[2]);
  checking.catch(() => {
    // Never print raw provider response or exception messages into release logs.
    console.error(JSON.stringify({ ok: false, code: 'MEL_COUNCIL_02_PROOF_READ_FAILED' }));
    process.exitCode = 1;
  });
}
