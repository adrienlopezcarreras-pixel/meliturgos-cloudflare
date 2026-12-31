const encoder = new TextEncoder();

function constantTimeEqual(left, right) {
  const a = encoder.encode(String(left ?? ''));
  const b = encoder.encode(String(right ?? ''));
  const length = Math.max(a.length, b.length);
  let diff = a.length ^ b.length;
  for (let index = 0; index < length; index += 1) {
    diff |= (a[index] ?? 0) ^ (b[index] ?? 0);
  }
  return diff === 0;
}

function jsonError(code, status) {
  return Response.json(
    { error: code, code },
    {
      status,
      headers: {
        'cache-control': 'no-store, no-cache, must-revalidate',
      },
    },
  );
}

/**
 * The cloud bridge workflow's claim/result/precommit calls carry a GitHub Actions OIDC
 * token instead of a bearer secret; the dev-bridge route verifies that token
 * (asynchronously) before doing anything. Every synchronous gate in front of
 * the route must let exactly these calls through.
 */
export function isOidcBridgeCall(request) {
  let path = '';
  try { path = new URL(request.url).pathname; } catch { return false; }
  return (path === '/api/dev-bridge/max3-cloud' || path === '/api/dev-bridge/claim' || path === '/api/dev-bridge/result' || path === '/api/dev-bridge/precommit')
    && !request.headers.get('authorization')
    && String(request.headers.get('x-mel-github-oidc') || '').trim() !== '';
}

export function authorizeDevBridge(request, env = {}) {
  const secrets = [
    typeof env.MEL_DEV_BRIDGE_TOKEN === 'string' ? env.MEL_DEV_BRIDGE_TOKEN.trim() : '',
    typeof env.MEL_CLOUD_BRIDGE_TOKEN === 'string' ? env.MEL_CLOUD_BRIDGE_TOKEN.trim() : '',
  ].filter(Boolean);
  if (!secrets.length) return jsonError('BRIDGE_NOT_CONFIGURED', 503);

  const authorization = request.headers.get('authorization') || '';
  const prefix = 'Bearer ';
  const provided = authorization.startsWith(prefix) ? authorization.slice(prefix.length) : '';
  if (!provided) return jsonError('BRIDGE_AUTH_REQUIRED', 401);

  let authorized = false;
  for (const secret of secrets) {
    const matches = constantTimeEqual(provided, secret);
    authorized = matches || authorized;
  }
  if (!authorized) return jsonError('BRIDGE_AUTH_REQUIRED', 401);

  return null;
}
