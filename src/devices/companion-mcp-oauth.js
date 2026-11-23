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
    const res = await fetch(url.toString(), {
      method: 'POST',
      headers: {
        authorization: 'Basic ' + basic,
        'content-type': 'application/x-www-form-urlencoded',
        accept: 'application/json'
      },
      body: new URLSearchParams({ token: match[1], token_type_hint: 'access_token' }),
      redirect: 'error',
      signal: AbortSignal.timeout(5000)
    });
    if (!res.ok) return { authenticated: false, owner: false };
    // Do not parse unbounded or non-JSON responses from the identity provider.
    const type = res.headers.get('content-type') || '';
    if (!/^application\/json(?:\s*;|\s*$)/i.test(type))
      return { authenticated: false, owner: false };
    const body = await res.text();
    if (body.length > 16384) return { authenticated: false, owner: false };
    const data = JSON.parse(body);
    const now = Math.floor(Date.now() / 1000);
    const audience = Array.isArray(data?.aud) ? data.aud : [data?.aud];
    const scopes = typeof data?.scope === 'string' ? data.scope.split(/\s+/) : [];
    const valid = scopes.includes('companion:status') && data?.active === true &&
      data?.sub === expectedSubject &&
      data?.iss === expectedIssuer &&
      audience.includes(expectedAudience) &&
      Number.isSafeInteger(data?.exp) && data.exp > now &&
      (!Number.isSafeInteger(data?.nbf) || data.nbf <= now) &&
      (!Number.isSafeInteger(data?.iat) || data.iat <= now);
    return { authenticated: valid, owner: valid, scopes: valid ? scopes.filter(scope => scope === 'companion:status' || scope === 'companion:control') : [] };
  } catch {
    return { authenticated: false, owner: false };
  }
}
