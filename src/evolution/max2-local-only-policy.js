// Internal candidate-only policy. No provider, schema installation, or write.
// Reuses the existing MEL green PC marker and canonical Companion consent.
import { localPcModelReady } from '../models/local-pc-model.js';
import { getOwnerCompanionComputeReadiness } from '../devices/companion-compute-admission.js';

export function isMax2LocalOnly(env, dag = null) {
  if (env?.MEL_INFERENCE === 'local-pc' || env?.AI?.__melLocalPc === true ||
      dag?.max2_execution_policy === 'LOCAL_ONLY') return true;
  // Unreadable DAG state is not evidence that metered execution is safe.
  // Treat it as a local-only veto, not as permission to execute locally.
  if (dag != null && (typeof dag !== 'object' || Array.isArray(dag) ||
      (Object.hasOwn(dag, 'nodes') && (!Array.isArray(dag.nodes) ||
       dag.nodes.some(node => !node || typeof node !== 'object' || Array.isArray(node)))))) return true;
  return Array.isArray(dag?.nodes) && dag.nodes.some(node =>
    Boolean(node.local_receipt) || (node.payload?.schema === 'mel.max2.receipt-step/v1' && node.payload.policy === 'LOCAL_ONLY'));
}

// A locally bound mission stays local even if a stale caller has lost the
// DAG or the PC mode marker. An unknown/malformed local journal is not
// evidence that cloud execution is safe.
export function isMax2LocalMission(env, job) {
  const result = job?.result_json;
  const journal = result?.max2_local_journal;
  return isMax2LocalOnly(env, result?.work_dag) ||
    result?.max2_implementation_intent?.executionPolicy === 'LOCAL_ONLY' ||
    (journal != null && (!Array.isArray(journal) || journal.length > 0));
}

export async function readMax2LocalReadiness(env) {
  const wait = code => ({ ok: false, code });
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
    const decision = getOwnerCompanionComputeReadiness({ ...row, metadata });
    if (!decision.allowed) return wait(decision.reason || 'MAX2_LOCAL_PC_NOT_READY');
    if (metadata.local_only_ollama_contract !== 'v1') return wait('LOCAL_AI_STRICT_ENGINE_REQUIRED');
    return { ok: true, device_id: ready.device_id, profile: decision.effective_profile,
      gpu_consent: decision.gpu_consent, execution_policy: 'LOCAL_ONLY' };
  } catch {
    return wait('MAX2_LOCAL_READINESS_UNAVAILABLE');
  }
}
