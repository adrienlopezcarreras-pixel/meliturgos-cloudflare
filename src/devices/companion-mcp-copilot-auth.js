const TOKEN = /^Bearer (melcp_[A-Za-z0-9_-]{43})$/i;
const DENY = Object.freeze({ authenticated: false, owner: false, scopes: [] });

// A distinct token namespace prevents failed service credentials from falling
// through to the ChatGPT OAuth verifier.
export function isCopilotCredential(request) {
  return /^Bearer\s+melcp_/i.test(request.headers.get('authorization') || '');
}

export async function verifyCopilotCredential(request, env) {
  const authorization = request.headers.get('authorization') || '';
  const match = TOKEN.exec(authorization);
  if (!match || typeof env?.COPILOT_MCP_CREDENTIAL !== 'string' ||
      typeof crypto.subtle.timingSafeEqual !== 'function') return DENY;

  let credential;
  try { credential = JSON.parse(env.COPILOT_MCP_CREDENTIAL); }
  catch { return DENY; }
  if (!credential || credential.enabled !== true || credential.revoked !== false ||
      credential.scope !== 'companion:status' ||
      credential.audience !== env.MCP_RESOURCE_URL ||
      request.url !== credential.audience ||
      !Number.isSafeInteger(credential.expires_at) ||
      credential.expires_at <= Math.floor(Date.now() / 1000) ||
      typeof credential.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(credential.sha256)) return DENY;
  let resource;
  try { resource = new URL(credential.audience); }
  catch { return DENY; }
  if (resource.protocol !== 'https:' || resource.username || resource.password ||
      resource.search || resource.hash || !resource.pathname.endsWith('/mcp')) return DENY;

  const expected = Uint8Array.from(credential.sha256.match(/../g), byte => parseInt(byte, 16));
  const actual = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(match[1]));
  if (!crypto.subtle.timingSafeEqual(actual, expected)) return DENY;
  return { authenticated: true, owner: true, scopes: ['companion:status'] };
}
