import { POWERSHELL_SCOPE, powerShellOAuthPrincipal } from '../companion-auth/powershell-scope.js';

const OAUTH_VERIFY_TIMEOUT_MS = 5000;

// A private RPC need not implement AbortSignal. Bound the caller's wait and
// ignore any result (or rejection) arriving after cancellation. This does not
// claim that an already-started remote operation has been physically cancelled.
async function boundedServiceTokenValidation(request, service, resource, token) {
  const signal = request.signal;
  if (signal?.aborted) return null;
  const deadline = performance.now() + OAUTH_VERIFY_TIMEOUT_MS;
  const expired = () => performance.now() >= deadline;
  let timer;
  let onAbort;
  const stopped = new Promise(resolve => {
    onAbort = () => resolve(null);
    signal?.addEventListener('abort', onAbort, { once: true });
    timer = setTimeout(onAbort, OAUTH_VERIFY_TIMEOUT_MS);
  });
  try {
    if (signal?.aborted || expired()) return null;
    const data = await Promise.race([
      Promise.resolve().then(() => signal?.aborted || expired() ? null : service.validateToken(resource, token)),
      stopped,
    ]);
    // A microtask can win before an overdue timer callback runs.
    return signal?.aborted || expired() ? null : data;
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', onAbort);
  }
}

// Bound the entire HTTP verification (headers AND body), including adapters
// that do not honor cancellation. Propagate abort to fetch and never await
// upstream cleanup before denying the caller.
async function boundedHttpIntrospection(request, operation) {
  const incoming = request.signal;
  if (incoming?.aborted) return null;
  const deadline = performance.now() + OAUTH_VERIFY_TIMEOUT_MS;
  const expired = () => performance.now() >= deadline;
  const controller = new AbortController();
  let timer, stop;
  const stopped = new Promise(resolve => {
    stop = () => { resolve(null); controller.abort(); };
    incoming?.addEventListener('abort', stop, { once: true });
    timer = setTimeout(stop, OAUTH_VERIFY_TIMEOUT_MS);
  });
  try {
    if (incoming?.aborted || expired()) { stop(); return null; }
    const data = await Promise.race([
      Promise.resolve().then(() => {
        if (controller.signal.aborted || expired()) { stop(); return null; }
        return operation(controller.signal);
      }),
      stopped,
    ]);
    if (expired()) { stop(); return null; }
    return incoming?.aborted || controller.signal.aborted ? null : data;
  } finally {
    clearTimeout(timer);
    incoming?.removeEventListener('abort', stop);
  }
}

async function readIntrospectionJson(res, signal) {
  const type = res.headers.get('content-type') || '';
  if (signal.aborted || !res.ok || !/^application\/json(?:\s*;|\s*$)/i.test(type) || !res.body?.getReader) {
    // The response can arrive after caller cancellation. Release it without
    // trusting the upstream source to settle cancellation.
    void res.body?.cancel().catch(() => {});
    return null;
  }
  const reader = res.body.getReader();
  const cancel = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', cancel, { once: true });
  const bytes = new Uint8Array(16384);
  let offset = 0;
  try {
    while (!signal.aborted) {
      const { done, value } = await reader.read();
      if (signal.aborted) return null;
      if (done) return JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes.subarray(0, offset)));
      if (!(value instanceof Uint8Array) || !value.length || value.length > bytes.length - offset) return null;
      bytes.set(value, offset);
      offset += value.length;
    }
    return null;
  } finally {
    signal.removeEventListener('abort', cancel);
    cancel();
    reader.releaseLock();
  }
}

/**
 * Verify a Cloudflare Workers OAuth Provider 1.x token through a private
 * authorization-Worker Service Binding. Never accept token claims from the
 * incoming request or an untrusted HTTP endpoint.
 *
 * Opt in with MCP_OAUTH_VALIDATION_MODE=service-binding; the legacy RFC 7662
 * verifier remains available until the new auth Worker is deployed.
 */
export async function verifyCompanionCloudflareOAuthOwner(request, env) {
  const deny = { authenticated: false, owner: false, scopes: [] };
  const resource = env?.MCP_RESOURCE_URL;
  const expectedSubject = env?.MCP_OAUTH_OWNER_SUB;
  const expectedIssuer = env?.MCP_OAUTH_ISSUER;
  if (env?.MCP_OAUTH_VALIDATION_MODE !== 'service-binding' ||
      typeof resource !== 'string' || typeof expectedSubject !== 'string' ||
      !expectedSubject || typeof expectedIssuer !== 'string' || !expectedIssuer ||
      typeof env?.AUTH_SERVER?.validateToken !== 'function') return deny;
  try {
    const resourceUrl = new URL(resource);
    const issuerUrl = new URL(expectedIssuer);
    if (resourceUrl.protocol !== 'https:' || resourceUrl.username || resourceUrl.password ||
        resourceUrl.hash || !resourceUrl.pathname.endsWith('/mcp') ||
        issuerUrl.protocol !== 'https:' || issuerUrl.username || issuerUrl.password ||
        issuerUrl.hash) return deny;
  } catch { return deny; }
  const authorization = request.headers.get('authorization') || '';
  // The service binding receives Cloudflare opaque tokens: userId:grantId:secret.
  const match = /^Bearer ([A-Za-z0-9._~+/%:-]+=*)$/i.exec(authorization);
  if (!match || match[1].length > 4096) return deny;
  try {
    const data = await boundedServiceTokenValidation(request, env.AUTH_SERVER, resource, match[1]);
    const now = Math.floor(Date.now() / 1000);
    if (!data || data.audience !== resource || data.userId !== expectedSubject ||
        !Number.isSafeInteger(data.expiresAt) || data.expiresAt <= now ||
        !Array.isArray(data.scope) || !data.scope.every(s => typeof s === 'string') ||
        !data.scope.includes('companion:status')) return deny;
    const scopes = data.scope.filter(s => s === 'companion:status' || s === 'companion:control' || s === 'mel:capabilities');
    const principal = powerShellOAuthPrincipal(env, data.userId, data.scope);
    if (principal) scopes.push(POWERSHELL_SCOPE);
    return { authenticated: true, owner: true, scopes, ...(principal ? { powerShellPrincipal: principal } : {}) };
  } catch { return deny; }
}

/** Select one explicit token-verification backend; no fallback on failure. */
export async function verifyConfiguredCompanionOAuthOwner(request, env) {
  if (env?.MCP_OAUTH_VALIDATION_MODE === 'service-binding')
    return verifyCompanionCloudflareOAuthOwner(request, env);
  if (env?.MCP_OAUTH_VALIDATION_MODE === 'introspection')
    return verifyCompanionOAuthOwner(request, env);
  return { authenticated: false, owner: false, scopes: [] };
}

/**
 * OAuth 2.0 opaque-token introspection verifier for the MEL MCP resource server.
 * This is an optional verifier; it does not expose any route or issue tokens.
 * Requires a trusted HTTPS introspection endpoint and server-side credentials.
 */
export async function verifyCompanionOAuthOwner(request, env) {
  const endpoint = env?.MCP_OAUTH_INTROSPECTION_URL;
  const clientId = env?.MCP_OAUTH_CLIENT_ID;
  const clientSecret = env?.MCP_OAUTH_CLIENT_SECRET;
  const expectedSubject = env?.MCP_OAUTH_OWNER_SUB;
  const expectedAudience = env?.MCP_OAUTH_AUDIENCE;
  const expectedIssuer = env?.MCP_OAUTH_ISSUER;
  if (![endpoint, clientId, clientSecret, expectedSubject, expectedAudience, expectedIssuer]
    .every(value => typeof value === 'string' && value.length > 0))
    return { authenticated: false, owner: false };
  let url;
  try { url = new URL(endpoint); } catch { return { authenticated: false, owner: false }; }
  if (url.protocol !== 'https:' || url.username || url.password || url.hash)
    return { authenticated: false, owner: false };
  const authorization = request.headers.get('authorization') || '';
  const match = /^Bearer ([A-Za-z0-9._~+/-]+=*)$/i.exec(authorization);
  if (!match || match[1].length > 4096) return { authenticated: false, owner: false };
  // RFC 6749 §2.3.1: encode client_id and client_secret as form components before Basic encoding.
  const formEncode = value => new URLSearchParams({ value }).toString().slice('value='.length);
  const basic = btoa(String.fromCharCode(...new TextEncoder().encode(
    formEncode(clientId) + ':' + formEncode(clientSecret)
  )));
  try {
    const data = await boundedHttpIntrospection(request, async signal => {
      const res = await fetch(url.toString(), {
        method: 'POST',
        headers: {
          authorization: 'Basic ' + basic,
          'content-type': 'application/x-www-form-urlencoded',
          accept: 'application/json'
        },
        body: new URLSearchParams({ token: match[1], token_type_hint: 'access_token' }),
        redirect: 'error',
        signal
      });
      return readIntrospectionJson(res, signal);
    });
    if (!data || request.signal?.aborted) return { authenticated: false, owner: false };
    const now = Math.floor(Date.now() / 1000);
    const audience = Array.isArray(data?.aud) ? data.aud : [data?.aud];
    const scopes = typeof data?.scope === 'string' ? data.scope.split(/\s+/) : [];
    const valid = scopes.includes('companion:status') && data?.active === true &&
      data?.sub === expectedSubject &&
      data?.iss === expectedIssuer &&
      audience.includes(expectedAudience) &&
      Number.isSafeInteger(data?.exp) && data.exp > now &&
      (!Object.hasOwn(data, 'nbf') || (Number.isSafeInteger(data.nbf) && data.nbf <= now)) &&
      (!Object.hasOwn(data, 'iat') || (Number.isSafeInteger(data.iat) && data.iat <= now));
    return { authenticated: valid, owner: valid, scopes: valid ? scopes.filter(scope => scope === 'companion:status' || scope === 'companion:control' || scope === 'mel:capabilities') : [] };
  } catch {
    return { authenticated: false, owner: false };
  }
}
