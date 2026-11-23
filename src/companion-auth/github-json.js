/**
 * Parse a small JSON object from a fixed GitHub HTTPS endpoint.
 * Enforces the byte limit while streaming; never buffers an unbounded body.
 */
export async function readGitHubJson(response, maxBytes = 16 * 1024) {
  if (!Number.isSafeInteger(maxBytes) || maxBytes < 1) return null;
  const type = response?.headers?.get('content-type') || '';
  if (!/^application\/(?:json|vnd\.github\+json)(?:\s*;|\s*$)/i.test(type)) return null;
  const lengthHeader = response.headers.get('content-length');
  if (lengthHeader !== null) {
    if (!/^[0-9]+$/.test(lengthHeader) || Number(lengthHeader) > maxBytes) return null;
  }
  const reader = response.body?.getReader();
  if (!reader) return null;
  const chunks = [];
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      if (!(value instanceof Uint8Array)) {
        await reader.cancel();
        return null;
      }
      total += value.byteLength;
      if (total > maxBytes) {
        await reader.cancel();
        return null;
      }
      chunks.push(value);
    }
    const bytes = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      bytes.set(chunk, offset);
      offset += chunk.byteLength;
    }
    const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    const value = JSON.parse(text);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    try { await reader.cancel(); } catch { /* ignore cancellation failures */ }
    return null;
  } finally {
    try { reader.releaseLock(); } catch { /* reader may already be released */ }
  }
}
