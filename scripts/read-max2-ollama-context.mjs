// Local observation only; device identity must come from the authenticated
// Companion caller. This does not grant compute permission or attest a device.
const ENDPOINT = 'http://127.0.0.1:11434/api/ps';
const MAX_BYTES = 262144;
const DIGEST = /^(?:sha256:)?[a-f0-9]{64}$/;
const NAME = /^[A-Za-z0-9_.:/-]{1,120}$/;

export function parseOllamaContext(raw, {model, digest, deviceId}) {
  if (typeof model !== 'string' || !NAME.test(model) || /cloud/i.test(model) ||
      typeof digest !== 'string' || !DIGEST.test(digest) ||
      typeof deviceId !== 'string' || !deviceId.trim() || deviceId.length > 256)
    throw Error('MAX2_CONTEXT_IDENTITY_INVALID');
  const expected = digest.replace(/^sha256:/, '');
  if (typeof raw !== 'string' || raw.length > MAX_BYTES)
    throw Error('MAX2_CONTEXT_RESPONSE_TOO_LARGE');
  const models = JSON.parse(raw)?.models;
  if (!Array.isArray(models) || models.length > 512)
    throw Error('MAX2_CONTEXT_RESPONSE_INVALID');
  const matches = models.filter(entry => entry?.name === model || entry?.model === model);
  const result = {model, digest: expected, deviceId, source: 'ollama-localhost/api/ps',
    contextTokens: null, status: 'UNKNOWN'};
  if (matches.length !== 1) return result;
  const entry = matches[0];
  if ((entry.name !== undefined && entry.name !== model) ||
      (entry.model !== undefined && entry.model !== model) ||
      typeof entry.digest !== 'string' || !DIGEST.test(entry.digest) ||
      entry.digest.replace(/^sha256:/, '') !== expected) return result;
  if (!Number.isSafeInteger(entry.context_length) || entry.context_length <= 0)
    return result;
  return {...result, contextTokens: entry.context_length, status: 'OBSERVED'};
}

export async function readOllamaContext(identity, {fetchImpl = globalThis.fetch} = {}) {
  const response = await fetchImpl(ENDPOINT, {method: 'GET', redirect: 'error',
    credentials: 'omit', cache: 'no-store', signal: AbortSignal.timeout(4000),
    headers: {accept: 'application/json'}});
  if (!response.ok || !response.body) throw Error('MAX2_CONTEXT_UNAVAILABLE');
  const reader = response.body.getReader();
  const decoder = new TextDecoder('utf-8', {fatal: true});
  let bytes = 0, raw = '';
  try {
    while (true) {
      const {done, value} = await reader.read();
      if (done) break;
      bytes += value.byteLength;
      if (bytes > MAX_BYTES) throw Error('MAX2_CONTEXT_RESPONSE_TOO_LARGE');
      raw += decoder.decode(value, {stream: true});
    }
    raw += decoder.decode();
    return {...parseOllamaContext(raw, identity), observedAt: new Date().toISOString()};
  } finally {
    try { await reader.cancel(); } catch {}
    reader.releaseLock();
  }
}
