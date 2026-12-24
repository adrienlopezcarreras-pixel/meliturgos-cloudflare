const TOKEN = /^Bearer (melcp_[A-Za-z0-9_-]{43})$/i;
const DENY = Object.freeze({ authenticated: false, owner: false, scopes: [] });

// A distinct token namespace prevents failed service credentials from falling
// through to the ChatGPT OAuth verifier.
export function isCopilotCredential(request) {
  return /^Bearer\s+melcp_/i.test(request.headers.get('authorization') || '');
}

function activeCredential(env) {
  if (env?.COPILOT_MCP_LEGACY_CREDENTIAL_ENABLED === 'false') return null;
  if (typeof env?.COPILOT_MCP_CREDENTIAL !== 'string') return null;
  let credential;
  try { credential = JSON.parse(env.COPILOT_MCP_CREDENTIAL); }
  catch { return null; }
  if (!credential || credential.enabled !== true || credential.revoked !== false ||
      credential.scope !== 'companion:status' ||
      credential.audience !== env.MCP_RESOURCE_URL ||
      !Number.isSafeInteger(credential.expires_at) ||
      credential.expires_at <= Math.floor(Date.now() / 1000) ||
      typeof credential.sha256 !== 'string' ||
      !/^[a-f0-9]{64}$/.test(credential.sha256) ||
      (Object.hasOwn(credential, 'credential_id') &&
       (typeof credential.credential_id !== 'string' ||
        !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(credential.credential_id)))) return null;
  let resource;
  try { resource = new URL(credential.audience); }
  catch { return null; }
  if (resource.protocol !== 'https:' || resource.username || resource.password ||
      resource.search || resource.hash || !resource.pathname.endsWith('/mcp')) return null;
  return credential;
}

export function activeCopilotCredentialId(env) {
  return activeCredential(env)?.credential_id || null;
}

export async function activeD1CopilotCredential(env, owner, id) {
  if (env?.COPILOT_MCP_D1_CREDENTIALS_ENABLED !== 'true' ||
      typeof id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(id))
    return false;
  const record = await env.DB.prepare("SELECT credential_id FROM copilot_status_credentials WHERE credential_id=? AND owner_id=? AND audience=? AND status='ACTIVE' AND expires_at>? LIMIT 1")
    .bind(id, owner, env.MCP_RESOURCE_URL, Date.now()).first();
  return record?.credential_id === id;
}

export async function verifyCopilotCredential(request, env) {
  const authorization = request.headers.get('authorization') || '';
  const match = TOKEN.exec(authorization);
  if (!match || typeof crypto.subtle.timingSafeEqual !== 'function') return DENY;
  const credential = activeCredential(env);
  const actual = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(match[1]));
  if (credential && request.url === credential.audience) {
    const expected = Uint8Array.from(credential.sha256.match(/../g), byte => parseInt(byte, 16));
    if (crypto.subtle.timingSafeEqual(actual, expected))
      return { authenticated: true, owner: true, scopes: ['companion:status'],
        ...(credential.credential_id ? { credentialId: credential.credential_id } : {}) };
  }
  if (env?.COPILOT_MCP_D1_CREDENTIALS_ENABLED !== 'true' || request.url !== env.MCP_RESOURCE_URL ||
      typeof env?.DB?.prepare !== 'function') return DENY;
  const owner = String(env.MEL_PERMISSION_OWNER_ID || env.MELITURGOS_USER || '');
  if (!owner || owner !== owner.trim() || owner.length > 80 || /[\x00-\x1f\x7f]/.test(owner)) return DENY;
  try {
    const record = await env.DB.prepare("SELECT credential_id,digest FROM copilot_status_credentials WHERE owner_id=? AND audience=? AND status='ACTIVE' AND expires_at>? LIMIT 1")
      .bind(owner, request.url, Date.now()).first();
    if (typeof record?.digest !== 'string' || !/^[a-f0-9]{64}$/.test(record.digest) ||
        typeof record.credential_id !== 'string' || !/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/.test(record.credential_id)) return DENY;
    const expected = Uint8Array.from(record.digest.match(/../g), byte => parseInt(byte, 16));
    if (!crypto.subtle.timingSafeEqual(actual, expected)) return DENY;
    return { authenticated: true, owner: true, scopes: ['companion:status'],
      credentialId: record.credential_id, credentialSource: 'd1' };
  } catch {
    return DENY;
  }
}
