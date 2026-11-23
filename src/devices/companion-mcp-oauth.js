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
  const basic = btoa(String.fromCharCode(...new TextEncoder().encode(clientId + ':' + clientSecret)));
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
    const data = await res.json();
    const now = Math.floor(Date.now() / 1000);
    const audience = Array.isArray(data?.aud) ? data.aud : [data?.aud];
    const valid = data?.active === true &&
      data?.sub === expectedSubject &&
      data?.iss === expectedIssuer &&
      audience.includes(expectedAudience) &&
      Number.isSafeInteger(data?.exp) && data.exp > now &&
      (!Number.isSafeInteger(data?.nbf) || data.nbf <= now) &&
      (!Number.isSafeInteger(data?.iat) || data.iat <= now);
    return { authenticated: valid, owner: valid };
  } catch {
    return { authenticated: false, owner: false };
  }
}
