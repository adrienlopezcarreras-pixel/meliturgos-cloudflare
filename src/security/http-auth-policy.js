import { requireAuth, permissionBrokerPrincipal, unauthorizedResponse } from '../core/security.js';
import { authorizeDevBridge, isOidcBridgeCall } from '../core/dev-bridge-auth.js';

const PUBLIC_GET_PREFIXES = Object.freeze(['/api/teacher/']);
const PUBLIC_GET_EXACT = Object.freeze(new Set(['/api/gen2/autonomy/control', '/api/public/contingency/heartbeat']));
const PUBLIC_POST_EXACT = Object.freeze(new Set(['/api/public/wordpress/chat', '/api/public/fides/chat']));
const PUBLIC_OPTIONS_EXACT = Object.freeze(new Set(['/api/public/wordpress/chat']));
const DELEGATED_PREFIXES = Object.freeze([
  '/api/device/v1/',
  '/api/computer/v1/',
  '/api/android/v1/',
  '/api/internal/github-action-relay/',
  '/api/internal/cloudflare-api-relay/',
]);
const DELEGATED_EXACT = Object.freeze(new Set([
  '/api/internal/release-launch-bootstrap',
  '/api/internal/sov-backup-download',
  '/api/internal/council-review',
  '/api/internal/contingency-probe',
]));

function methodOf(request) {
  return String(request?.method || 'GET').toUpperCase();
}

/**
 * Canonical HTTP authentication policy for the deployed Worker.
 *
 * Every /api route is owner-authenticated by default. The only exceptions are
 * explicit public read-only surfaces and protocols that enforce a stronger,
 * purpose-specific credential in their own handler (device/computer tokens and
 * the ephemeral release bootstrap secret). Dev Bridge uses its dedicated bearer
 * token here as defense in depth even though the outer Professor entrypoint also
 * gates it.
 */
export function classifyHttpAuthSurface(request) {
  const url = new URL(request.url);
  const path = url.pathname;
  const method = methodOf(request);

  // Broker authentication is isolated from operator authentication. Match only
  // implemented paths and methods; never delegate a general prefix.
  if ((method === 'GET' && (path === '/permission-center' ||
      ['/api/permissions/v1/health', '/api/permissions/v1/grants', '/api/permissions/v1/audit', '/api/permissions/v1/devices'].includes(path))) ||
      (method === 'POST' && (['/api/permissions/v1/grants', '/api/permissions/v1/authorize', '/api/permissions/v1/devices',
        '/api/permissions/v1/copilot-credentials/rotate'].includes(path) ||
        /^\/api\/permissions\/v1\/grants\/[a-zA-Z0-9-]{36}\/revoke$/.test(path) ||
        /^\/api\/permissions\/v1\/copilot-credentials\/[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}\/revoke$/.test(path) ||
        /^\/api\/permissions\/v1\/devices\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/revoke$/.test(path) ||
        /^\/api\/permissions\/v1\/jobs\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/assign$/.test(path)))) {
    return Object.freeze({ kind: 'BROKER_OWNER_AUTH', path, method });
  }

  // Only these five mutations delegate to the MEL WORK handler, which
  // verifies the Broker owner or explicitly enabled bound device credential.
  if (method === 'POST' && /^\/api\/mel\/work\/v1\/jobs\/[A-Za-z0-9][A-Za-z0-9._:-]{0,127}\/(claim|heartbeat|checkpoint|complete|fail)$/.test(path)) {
    return Object.freeze({ kind: 'DELEGATED_STRONG_AUTH', path, method });
  }
  // A single owner workflow, verified asynchronously for this exact
  // audience, Worker and control revision by the local launch handler.
  if (method === 'POST' && path === '/api/gen2/autonomy/owner-local-launch'
      && request.headers?.get('x-mel-github-oidc')) {
    return Object.freeze({kind:'DELEGATED_STRONG_AUTH',path,method});
  }
  if (!path.startsWith('/api/')) return Object.freeze({ kind: 'NON_API', path, method });

  if (
    (method === 'GET' && (PUBLIC_GET_EXACT.has(path) || PUBLIC_GET_PREFIXES.some(prefix => path.startsWith(prefix))))
    || (method === 'POST' && PUBLIC_POST_EXACT.has(path))
    || (method === 'OPTIONS' && PUBLIC_OPTIONS_EXACT.has(path))
  ) {
    return Object.freeze({ kind: 'PUBLIC_SANITIZED', path, method });
  }

  if (path.startsWith('/api/dev-bridge/')) {
    return Object.freeze({ kind: 'DEV_BRIDGE_TOKEN', path, method });
  }

  if (
    DELEGATED_EXACT.has(path)
    || DELEGATED_PREFIXES.some(prefix => path.startsWith(prefix))
  ) {
    return Object.freeze({ kind: 'DELEGATED_STRONG_AUTH', path, method });
  }

  return Object.freeze({ kind: 'OWNER_AUTH', path, method });
}

export function enforceHttpAuthPolicy(request, env) {
  const policy = classifyHttpAuthSurface(request);

  if (policy.kind === 'BROKER_OWNER_AUTH') {
    return permissionBrokerPrincipal(request, env) ? null : unauthorizedResponse(request);
  }

  if (policy.kind === 'OWNER_AUTH') {
    const auth = requireAuth(request, env);
    return auth.ok ? null : auth.response;
  }

  if (policy.kind === 'DEV_BRIDGE_TOKEN') {
    // The cloud bridge workflow proves itself with a GitHub Actions OIDC token;
    // the dev-bridge route verifies it (asynchronously) before doing anything.
    if (isOidcBridgeCall(request)) return null;
    return authorizeDevBridge(request, env);
  }

  return null;
}

export const HTTP_AUTH_POLICY = Object.freeze({
  public_get_prefixes: PUBLIC_GET_PREFIXES,
  public_get_exact: Object.freeze([...PUBLIC_GET_EXACT]),
  public_post_exact: Object.freeze([...PUBLIC_POST_EXACT]),
  public_options_exact: Object.freeze([...PUBLIC_OPTIONS_EXACT]),
  delegated_prefixes: DELEGATED_PREFIXES,
  delegated_exact: Object.freeze([...DELEGATED_EXACT]),
  default_api_policy: 'OWNER_AUTH',
});
