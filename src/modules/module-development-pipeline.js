import { assertModuleLabInspection } from './module-lab-artifacts.js';
import { isMax2LocalOnly } from '../evolution/max2-local-only-policy.js';
import { prepareDevelopmentRequest, prepareLocalDevelopmentRequest, authorizeDevelopmentPlan } from '../evolution/development-preflight.js';

function requireAdapter(name, value) {
  if (typeof value !== 'function') {
    throw Object.assign(new Error(`MODULE_LAB_ADAPTER_REQUIRED:${name}`), {
      code: 'MODULE_LAB_ADAPTER_REQUIRED',
      stage: name,
      status: 500,
    });
  }
  return value;
}

function sanitizedArtifact(value) {
  if (value == null) return null;
  const raw = JSON.stringify(value);
  if (typeof raw !== 'string' || /(?:password|api[_ -]?key|authorization|bearer\s|\btoken\b|\botp\b|secret\s*[=:])/i.test(raw)) {
    throw Object.assign(new Error('MODULE_LAB_SECRET_LIKE_ARTIFACT'), {
      code: 'MODULE_LAB_SECRET_LIKE_ARTIFACT',
      status: 400,
    });
  }
  if (raw.length > 100_000) {
    throw Object.assign(new Error('MODULE_LAB_ARTIFACT_TOO_LARGE'), {
      code: 'MODULE_LAB_ARTIFACT_TOO_LARGE',
      status: 413,
    });
  }
  return JSON.parse(raw);
}

/**
 * Read-only evidence collection. The inspection adapter is supplied by the
 * trusted runtime, not by an HTTP request. Preflight authorizes no model,
 * spec, generation, test execution, sandbox execution or activation here.
 */
export async function inspectModuleLabRequest({ env, goal, context = {}, signal, inspect } = {}) {
  const local = isMax2LocalOnly(env, context?.work_dag)
    || context?.execution_policy === 'LOCAL_ONLY' || context?.executionPolicy === 'LOCAL_ONLY'
    || context?.local_only === true;
  const preflight = local
    ? prepareLocalDevelopmentRequest({ goal, signal })
    : await prepareDevelopmentRequest({ goal, signal });
  if (preflight?.code_inspection_allowed !== true || preflight?.code_generation_allowed !== false) {
    throw Object.assign(new Error('MODULE_LAB_INSPECTION_NOT_AUTHORIZED'), {
      code: 'MODULE_LAB_INSPECTION_NOT_AUTHORIZED', stage: 'INSPECTION', status: 409,
    });
  }
  signal?.throwIfAborted();
  const inspection = sanitizedArtifact(await requireAdapter('inspect', inspect)({
    goal: preflight.goal,
    preflight: structuredClone(preflight),
    context,
    signal,
  }));
  signal?.throwIfAborted();
  assertModuleLabInspection(inspection);
  if (['authorized','development_allowed','code_generation_allowed','activation_allowed']
      .some(key => Object.hasOwn(inspection,key) && inspection[key] !== false)) {
    throw Object.assign(new Error('MODULE_LAB_INSPECTION_AUTHORITY_INVALID'), {
      code: 'MODULE_LAB_INSPECTION_AUTHORITY_INVALID', stage: 'INSPECTION', status: 409,
    });
  }
  return {
    ok: true,
    status: 'INSPECTED_AWAITING_AUTHORIZATION',
    goal: preflight.goal,
    preflight,
    inspection,
    development_allowed: false,
    code_generation_allowed: false,
    activation_allowed: false,
    release_gate_required: true,
    stages: [
      { stage: 'INSPECTION', status: 'PASS' },
      { stage: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION', status: 'BLOCKED' },
    ],
  };
}

/**
 * Existing development entrypoint remains fail-closed. It may now collect
 * code-inspection evidence, but no independently qualified grant is wired
 * into this pipeline yet. Do not treat inspection or a historical Council
 * report as permission to call downstream mutating adapters.
 */
export async function runModuleLabPipeline(options = {}) {
  const report = await inspectModuleLabRequest(options);
  try {
    authorizeDevelopmentPlan(report.preflight, report.inspection);
  } catch (error) {
    if (error?.code !== 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED') throw error;
  }
  // Even if the general preflight later gains a new mode, this pipeline
  // needs its own trusted runtime wiring before it may execute generation.
  throw Object.assign(new Error('INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED'), {
    code: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION_REQUIRED',
    stage: 'INDEPENDENT_DEVELOPMENT_AUTHORIZATION',
    status: 409,
  });
}
