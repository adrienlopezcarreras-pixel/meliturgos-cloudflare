// Internal candidate-only policy. No provider, schema installation, or write.
// Reuses the existing MEL green PC marker and canonical Companion consent.
import { recommendPinnedAdaptiveModel } from './max2-adaptive-model-selector.js';
import { readMax2OneClickPolicy } from './max2-one-click-policy.js';
import { localPcModelReady } from '../models/local-pc-model.js';
import { COMPANION_COMPUTE_PROFILES,getOwnerCompanionComputeReadiness,supportsMax2ObservedCpuGuard,supportsMax2OwnerProfiles,max2CpuThreshold } from '../devices/companion-compute-admission.js';

// The same 20-second observation horizon as the Companion owner status.
const receiptVetoStates=new Set(['receipt_pending','execution_intent_pending','local_slot_quarantined',
  'journal_read_failed','journal_delivery_failed','journal_cleanup_failed','execution_cycle_unavailable']);
export function hasFreshMax2CompanionReceiptVeto(metadata,now=Date.now()){
  const queue=metadata?.command_queue_diag;
  const at=queue?.received_at;
  return Number.isSafeInteger(at)&&at>0&&at<=now&&now-at<=20000&&receiptVetoStates.has(queue.state);
}

const requestLocalMarker = env => env?.MEL_INFERENCE === 'LOCAL_ONLY'
  || env?.MEL_INFERENCE === 'local-pc' || env?.AI?.__melLocalPc === true;

export function isMax2LocalOnly(env, dag = null) {
  // The canonical production engine selector is also a local-only veto,
  // even without a request-scoped green PC marker. Direct MAX2 callers
  // must not enter the metered lane when the PC is offline or unselected.
  // Legacy admission must also stop before inspecting AI bindings under MAX3.
  if (env?.MEL_AUTONOMY_ENGINE === 'MAX3_ONLY' ||
      env?.MEL_AUTONOMY_ENGINE === 'MAX2_ONLY' || requestLocalMarker(env) ||
      dag?.max2_execution_policy === 'LOCAL_ONLY') return true;
  // Unreadable DAG state is not evidence that metered execution is safe.
  // Treat it as a local-only veto, not as permission to execute locally.
  if (dag != null && (typeof dag !== 'object' || Array.isArray(dag) ||
      (Object.hasOwn(dag, 'nodes') && (!Array.isArray(dag.nodes) ||
       dag.nodes.some(node => !node || typeof node !== 'object' || Array.isArray(node)))))) return true;
  return Array.isArray(dag?.nodes) && dag.nodes.some(node =>
    Boolean(node.local_receipt) || (node.payload?.schema === 'mel.max2.receipt-step/v1' && node.payload.policy === 'LOCAL_ONLY'));
}

// A bounded CPU-light Ollama response can take longer than the old 40s window.
// Keep margin below the signed native admission maximum of 120 seconds.
export const MAX2_LOCAL_INFERENCE_TIMEOUT_MS=110_000;

// A locally bound mission stays local even if a stale caller has lost the
// DAG or the PC mode marker. An unknown/malformed local journal is not
// evidence that cloud execution is safe.
export function isMax2LocalMission(env, job) {
  const result = job?.result_json;
  const journal = result?.max2_local_journal;
  return isMax2LocalOnly(env, result?.work_dag) ||
    job?.plan_json?.max2_execution_policy === 'LOCAL_ONLY' ||
    job?.plan_json?.preflight?.execution_policy === 'LOCAL_ONLY' ||
    result?.max2_implementation_intent?.executionPolicy === 'LOCAL_ONLY' ||
    (journal != null && (!Array.isArray(journal) || journal.length > 0));
}

export async function readMax2LocalReadiness(env, { requirePinnedModel = false, cpuRecoveryAfter = null } = {}) {
  const wait = (code, detail) => ({ ok: false, code, ...(detail ? { detail } : {}) });
  if (!env?.DB?.prepare) return wait('MAX2_LOCAL_CANONICAL_DB_REQUIRED');
  try {
    const ready = await localPcModelReady(env);
    if (!ready?.ok || !ready.device_id) return wait(ready?.code || 'MAX2_LOCAL_PC_NOT_READY');
    const row = await env.DB.prepare('SELECT * FROM computer_devices WHERE id=? LIMIT 1')
      .bind(ready.device_id).first();
    if (!row || row.id !== ready.device_id || String(row.platform).toLowerCase() !== 'windows')
      return wait('MAX2_LOCAL_DEVICE_UNVERIFIED');
    const metadata = JSON.parse(row.metadata || '{}');
    if (metadata.remote_access_enabled !== true) return wait('COMPANION_REMOTE_ACCESS_DISABLED');
    // Known fresh unresolved native receipts block new work. This never
    // clears, retries or adjudicates a journal. Missing/stale diagnostics
    // do not become proof of recovery; canonical claim fences still apply.
    if (hasFreshMax2CompanionReceiptVeto(metadata)) return wait('MAX2_COMPANION_RECEIPT_RECONCILIATION_REQUIRED');
    const decision = getOwnerCompanionComputeReadiness({ ...row, metadata },{max2:requirePinnedModel});
    if (!decision.allowed) return wait(decision.reason || 'MAX2_LOCAL_PC_NOT_READY',
      ['INSUFFICIENT_FREE_RAM','PC_CPU_BUSY'].includes(decision.reason) ? decision.resource_detail : undefined);
    if (metadata.local_only_ollama_contract !== 'v1') return wait('LOCAL_AI_STRICT_ENGINE_REQUIRED');
    // Owner-authorized MAX2 operations pin the exact local model digest.
    if (requirePinnedModel && metadata.local_only_model_digest_contract !== 'v1')
      return wait('LOCAL_AI_MODEL_DIGEST_ENGINE_REQUIRED');
    if (!supportsMax2ObservedCpuGuard(metadata))
      return wait('LOCAL_AI_CPU_GUARD_ENGINE_REQUIRED');
    // Legacy engines and unpinned operations still require the light profile.
    const ownerProfiles=requirePinnedModel&&supportsMax2OwnerProfiles(metadata);
    const lightWait = detail => wait('LOCAL_AI_REQUIRED_LIGHT_PROFILE_UNAVAILABLE', detail);
    if (!ownerProfiles && decision.profile !== 'light') return lightWait('OWNER_PROFILE_NOT_LIGHT');
    if (decision.effective_profile !== decision.profile) return lightWait('EFFECTIVE_PROFILE_NOT_LIGHT');
    if (!Number.isFinite(metadata.local_compute_telemetry?.cpu_percent))
      return lightWait('CPU_SAMPLE_INVALID');
    // Legacy signed v1 engines still enforce the old global limit locally.
    // v2 uses only the existing Companion PC-priority overload policy.
    if (metadata.max2_observed_cpu_guard_contract === 'v1' && metadata.local_compute_telemetry.cpu_percent >= 15)
      return lightWait('CPU_AT_OR_ABOVE_TARGET');
    if (metadata.local_compute_telemetry.active_jobs !== 0)
      return lightWait('IDLE_SLOT_NOT_CONFIRMED');
    // After an actual CPU abort require a new observation beyond the
    // cooldown and leave room for the selected profile below the PC limit.
    // This can only restrict admission. The native guard still runs.
    if (cpuRecoveryAfter !== null) {
      const t = metadata.local_compute_telemetry;
      if (!Number.isSafeInteger(cpuRecoveryAfter) || cpuRecoveryAfter <= 0 ||
          !Number.isSafeInteger(t.observed_at) || t.observed_at < cpuRecoveryAfter ||
          t.observed_at > Date.now() ||
          t.cpu_percent + COMPANION_COMPUTE_PROFILES[decision.profile].cpu_percent >= max2CpuThreshold(ownerProfiles?metadata:null))
        return wait('MAX2_LOCAL_TEACHER_CPU_COOLDOWN');
    }
    return { ok: true, device_id: ready.device_id, profile: decision.effective_profile,
      gpu_consent: decision.gpu_consent, execution_policy: 'LOCAL_ONLY',
      ...(requirePinnedModel ? { adaptive_telemetry: {
        cpu_percent: metadata.local_compute_telemetry.cpu_percent,
        free_ram_mb: metadata.local_compute_telemetry.free_ram_mb,
        active_jobs: metadata.local_compute_telemetry.active_jobs,
        observed_at: metadata.local_compute_telemetry.observed_at,
        gpu_available: metadata.local_compute_telemetry.gpu_available,
        cpu_threshold_percent: max2CpuThreshold(ownerProfiles ? metadata : null),
      } } : {}) };
  } catch {
    return wait('MAX2_LOCAL_READINESS_UNAVAILABLE');
  }
}

// Read-only status for the owner and release evidence. A healthy machine
// alone cannot satisfy an explicit one-click policy for a different PC.
export async function readMax2LocalAdmission(env) {
  const ready = await readMax2LocalReadiness(env, { requirePinnedModel: true });
  if (!ready.ok || !Object.hasOwn(env, 'MEL_MAX2_ONE_CLICK_LOCAL_MODELS')) return ready;
  const policy = readMax2OneClickPolicy(env);
  if (!policy) return { ok: false, code: 'MAX2_ONE_CLICK_POLICY_UNAVAILABLE' };
  if (policy.implementationSpec.deviceId !== ready.device_id)
    return { ok: false, code: 'MAX2_REVIEW_DEVICE_CHANGED' };
  return ready;
}

// Advisory recommendation only; never grants execution.
export async function readMax2AdaptiveRecommendation(env, mission = {}) {
  return recommendFromAdmission(env, await readMax2LocalAdmission(env), mission);
}

async function recommendFromAdmission(env, ready, mission = {}) {
  if (!ready.ok) return { ...ready, activationAuthorized: false };
  const policy = readMax2OneClickPolicy(env);
  if (!policy) return { ok: false, code: 'MAX2_ONE_CLICK_POLICY_UNAVAILABLE', activationAuthorized: false };
  return recommendPinnedAdaptiveModel({ ...mission, readiness: ready, modelSpecs: policy.modelSpecs });
}

// Release observation is deliberately separate from cloud Council proof.
// This is admission metadata only, not a local model invocation or usage proof.
export async function readMax2LocalReleasePreflight(env) {
  const ready = await readMax2LocalAdmission(env);
  const adaptive = ready.ok ? await recommendFromAdmission(env, ready) : null;
  return {
    schema: 'mel.max2.local-release-preflight/v1',
    // Preserve the request-marker semantics of the existing release proof.
    mode_selected: requestLocalMarker(env),
    runtime_enabled: env?.MEL_MAX2_RUNTIME_ENABLED === 'true',
    local_runtime_enabled: env?.MEL_MAX2_LOCAL_RUNTIME_ENABLED === 'true',
    local_readiness: ready.ok ? 'READY' : 'WAIT',
    reason: ready.ok ? 'LOCAL_ADMISSION_METADATA_READY' : ready.code,
    reason_detail: ready.detail ?? null,
    adaptive_recommendation: adaptive?.ok ? { model: adaptive.model, complexity: adaptive.complexity, activation_authorized: false } : null,
    profile: ready.ok ? ready.profile : null,
    cpu_target_percent: ready.ok ? COMPANION_COMPUTE_PROFILES[ready.profile].cpu_percent : 15,
    cloud_invocation_allowed: false,
    provider_invocation_attempted: false,
    activation_authorized: false,
    production_readiness: false,
  };
}
