/**
 * Parse a small JSON response from a fixed GitHub HTTPS endpoint.
 * Reject unexpected MIME types and oversized bodies before JSON parsing.
 */
export async function readGitHubJson(response, maxBytes = 16 * 1024) {
  const type = response?.headers?.get('content-type') || '';
  if (!/^application\/json(?:\s*;|\s*$)/i.test(type)) return null;
  const declared = Number(response.headers.get('content-length'));
  if (Number.isFinite(declared) && declared > maxBytes) return null;
  try {
    const body = await response.text();
    if (new TextEncoder().encode(body).byteLength > maxBytes) return null;
    const value = JSON.parse(body);
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}
