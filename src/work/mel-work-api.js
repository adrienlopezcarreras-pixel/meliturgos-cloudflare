import { permissionBrokerPrincipal, permissionBrokerDeviceAllowed } from '../core/security.js';
import { D1DevJobRepository } from '../dev/d1-dev-job-repository.js';
import { resolveBoundComputerPrincipal } from '../security/permission-device-binding.js';

const PREFIX = '/api/mel/work/v1/jobs/';
const NO_STORE = { 'cache-control': 'no-store' };

function response(body, status = 200) {
  return Response.json(body, { status, headers: NO_STORE });
}
function safeJobId(value) {
  return typeof value === 'string' && /^[A-Za-z0-9][A-Za-z0-9._:-]{0,127}$/.test(value);
}
async function readBody(request) {
  try {
    const value = await request.json();
    return value && typeof value === 'object' && !Array.isArray(value) ? value : null;
  } catch {
    return null;
  }
}

/**
 * Authenticated MEL work boundary. The owner is derived from Broker
 * credentials, never from request JSON. Every mutation rechecks the exact
 * owner/device mel:execute grant inside the canonical job repository.
 */
export async function maybeHandleMelWorkApi(request, env, { repository = null, now = Date.now } = {}) {
  const url = new URL(request.url);
  if (!url.pathname.startsWith(PREFIX)) return null;
  if (request.method !== 'POST') return response({ ok: false, code: 'METHOD_NOT_ALLOWED' }, 405);
  if (request.headers.get('sec-fetch-site') === 'cross-site' ||
      (request.headers.has('origin') && request.headers.get('origin') !== url.origin))
    return response({ ok:false, code:'CROSS_SITE_MUTATION_DENIED' },403);
  const deviceMode = request.headers.has('x-mel-computer-id');
  // Never fall back to owner credentials after a failed device authentication.
  const bound = deviceMode && env.MEL_WORK_DEVICE_AUTH_ENABLED === 'true'
    ? await resolveBoundComputerPrincipal(env, request, { includeCredentialHash:true }) : null;
  const principal = deviceMode ? bound : permissionBrokerPrincipal(request, env);
  if (!principal) return response({ ok: false, code: 'AUTH_REQUIRED' }, 401);
  const match = url.pathname.slice(PREFIX.length).match(/^([A-Za-z0-9][A-Za-z0-9._:-]{0,127})\/(claim|heartbeat|checkpoint|complete|fail)$/);
  if (!match || !safeJobId(match[1])) return response({ ok: false, code: 'MEL_WORK_ROUTE_INVALID' }, 404);
  const [, jobId, operation] = match;
  const body = await readBody(request);
  if (!body) return response({ ok: false, code: 'INVALID_JSON' }, 400);
  const agentId = typeof body.agent_id === 'string' ? body.agent_id : '';
  const deviceId = typeof body.device_id === 'string' ? body.device_id : '';
  if (!deviceId || (deviceMode ? deviceId !== bound.deviceId : !permissionBrokerDeviceAllowed(env, principal, deviceId))) return response({ ok: false, code: 'PERMISSION_DEVICE_NOT_ALLOWED' }, 403);
  // Only the server may request this constraint. The caller cannot disable
  // it in JSON. Owner credentials alone do not prove a live device identity.
  const permission = { owner: principal.owner, deviceId, grantId: body.grant_id ?? null, requireBoundDevice: true, requireJobOwner: true,
    ...(deviceMode ? { deviceCredentialHash:bound.credentialHash } : {}) };
  const headerKey = request.headers.get('idempotency-key');
  const bodyKey = body.idempotency_key;
  // Reject ambiguous retries before any lease or job mutation. A gateway
  // header must not silently override a different key in the payload.
  if (headerKey !== null && bodyKey != null && headerKey !== bodyKey) {
    return response({ ok: false, code: 'MEL_WORK_IDEMPOTENCY_KEY_CONFLICT' }, 400);
  }
  const idempotencyKey = headerKey ?? bodyKey ?? '';
  const repo = repository || new D1DevJobRepository(env.DB, { permissionEnv: env });
  if (repository && !repository.permissionEnv) repository.permissionEnv = env;

  try {
    let result;
    if (operation === 'claim') {
      result = await repo.claimMelWork(jobId, {
        agentId, idempotencyKey, leaseMs: body.lease_ms ?? 60_000, now: now(), permission,
      });
    } else if (operation === 'heartbeat') {
      result = await repo.heartbeatMelWork(jobId, {
        agentId, idempotencyKey, leaseMs: body.lease_ms ?? 60_000, now: now(), permission,
      });
    } else if (operation === 'checkpoint') {
      result = await repo.checkpointMelWork(jobId, {
        agentId, idempotencyKey, checkpoint: body.checkpoint, now: now(), permission,
      });
    } else {
      result = await repo.finalizeMelWork(jobId, {
        agentId, idempotencyKey, outcome: operation === 'complete' ? 'COMPLETED' : 'FAILED',
        evidence: body.evidence ?? {}, now: now(), permission,
      });
    }
    if (!result) return response({ ok: false, code: 'MEL_WORK_NOT_AUTHORIZED_OR_CONFLICT' }, 403);
    return response({ ok: true, operation, result });
  } catch (error) {
    const code = typeof error?.code === 'string' ? error.code : 'MEL_WORK_REQUEST_FAILED';
    const status = code.endsWith('_INVALID') || code.includes('REQUIRED') || code.includes('TOO_LARGE') ? 400 : 409;
    return response({ ok: false, code }, status);
  }
}
