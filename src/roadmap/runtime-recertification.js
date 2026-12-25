import { ROADMAP_TRUTH_WINDOW_MS, ROADMAP_PROOF_SOURCES, computeRoadmapTruth, REVISION_BOUND_RECERTIFICATIONS } from './roadmap-truth.js';
import { getAutonomyControl } from '../evolution/autonomy-control.js';
import { proofRecipeRoadmapItem } from './proof-recipe-contracts.js';
import { isRemovedCouncilRoadmapId } from './removed-council.js';

// Reviewed core-only diagnostics. No tool inferred from risk alone, no arbitrary
// input, connector mutation, model call, physical action or adapter activation.
export const ROADMAP_RECERTIFICATION_PROFILES = Object.freeze({
  "MEL-CHAT-04": "code.pinned-read.verify",
  "MEL-SEC-04": "policy.owner-stop.verify",
  "MEL-AUG-02": "policy.zero-euro-governor.verify",
  "GEN2-22": "media.local-voice-roundtrip.verify",
  "GEN2-28": "windows.companion-live.verify",
  "GEN2-53": "cloudflare.canary-rollback.verify",
  "GEN2-02": "identity.portability.verify",
  "GEN2-61": "roadmap.final-report.verify",
  "GEN2-51": "api.versioning.verify",
  "GEN2-52": "prompt.strategy.versioning.verify",
  "GEN2-11": "knowledge.graph.verify",
  "GEN2-10": "memory.contradiction.provenance.verify",
  "GEN2-50": "mcp.compatibility.verify",
  "MEL-SEC-01": "security.prompt-injection-firewall.verify",
  "MEL-EVOL-03": "evolution.proof-loop.verify",
  "MEL-EVAL-01": "evaluation.benchmark-contract.verify",
  "GEN2-43": "evaluation.model-watch.verify",
  "GEN2-03": "models.registry.verify",
  "GEN2-04": "models.router-fallback.verify",
  "MEL-CONTEXT-02": "context.long-decisions.verify",
  "MEL-CONTEXT-04": "context.interpreter.verify",
  "MEL-MEM-02": "memory.exchange-sync.verify",
  "MEL-MEM-06": "memory.unified-operational.verify",
  "MEL-COUNCIL-04": "models.task-learning.verify",
  "GEN2-32": "connectors.sdk-catalog.verify",
  "MEL-COUNCIL-03": "teacher.escalation.verify",
  "MEL-CONTEXT-01": "context.queue.verify",
  "MEL-CONN-01": "wordpress.public-boundary.verify",
  "MEL-CONN-02": "connectors.installable-catalog.verify",
  "MEL-VOICE-01": "voice.wake-phrase.verify",
  "MEL-AVATAR-01": "avatar.motion.verify",
  "MEL-AVATAR-02": "avatar.lipsync.verify",
  "MEL-AVATAR-03": "avatar.identity.verify",
  "GEN2-26": "pwa.manifest.verify",
  "MEL-SEC-05": "security.secret-harvest.verify",
  "GEN2-54": "ui.control-center.verify",
  "MEL-UI-01": "ui.home-minimal.verify",
  "MEL-UI-02": "ui.touch-avatar.verify",
  "MEL-UI-03": "ui.favicon.verify",
  "MEL-UI-06": "ui.file-paste.verify"
});
export const ROADMAP_RECERTIFICATION_REVISION = '2026-11-06-runtime-v1';

// A V7 recipe for an already instrumented parent introduces an independent
// diagnostic. Keep the original capability and device receipts mandatory.
export function supplementaryDiagnostic(id) {
  const tool = Object.hasOwn(ROADMAP_RECERTIFICATION_PROFILES, id) && ROADMAP_RECERTIFICATION_PROFILES[id];
  const source = ROADMAP_PROOF_SOURCES[id];
  return tool && source && !source.capabilities?.includes(tool) ? tool : null;
}

export function requiresRuntimeReceipt(id) {
  return REVISION_BOUND_RECERTIFICATIONS.includes(id) || Boolean(supplementaryDiagnostic(id));
}

function hasCurrentDiagnostic(item, capability, job = null) {
  return Array.isArray(item?.proofs) && item.proofs.some(p =>
    p?.proof_scope === 'SOFTWARE_RUNTIME_RECERTIFICATION' && p.id === capability &&
    p.ok > 0 && !(p.ko > 0 && Number(p.last_ko || 0) >= Number(p.last_ok || 0)) &&
    Boolean(p.job_id) && /^[a-f0-9]{40}$/.test(p.deployed_sha) &&
    (!job || (p.job_id === job.id && p.deployed_sha === job.result_json.runtime_recertification.deployed_sha)));
}

export function awaitingOriginalReceipts(job, truth, {now = Date.now()} = {}) {
  if (truth?.available !== true || !isAcceptedRuntimeRecertificationJob(job, {now})) return false;
  const id = job.optional_context.roadmap_id;
  const item = truth.items?.[id];
  return item?.truth === 'PARTIAL_LIVE' && Boolean(supplementaryDiagnostic(id)) &&
    hasCurrentDiagnostic(item, job.result_json.runtime_recertification.capability, job);
}

export function withRuntimeRecertification(roadmap, truth, { acceptedCodeIds = [] } = {}) {
  // Historical records remain in MASTER_ROADMAP, not in the execution
  // queue. Even missing truth or a forged green receipt cannot re-enqueue Council.
  if (roadmap.some(row => isRemovedCouncilRoadmapId(row.id))) {
    roadmap = roadmap.filter(row => !isRemovedCouncilRoadmapId(row.id));
  }
  if (truth?.available !== true) return roadmap;
  const codeDelivered = new Set(acceptedCodeIds);
  const recipeWork = [];
  const items = roadmap.map(item => {
    if (String(item.status).toUpperCase() === 'REGRESSED') return item;
    if ((item.status !== 'DONE_VERIFIED' && !codeDelivered.has(item.id)) || truth.items?.[item.id]?.truth === 'VERIFIED_LIVE') return item;
    const capability = ROADMAP_RECERTIFICATION_PROFILES[item.id];
    if (!capability) {
      const recipe = proofRecipeRoadmapItem(item);
      if (recipe) recipeWork.push(recipe);
      return { ...item, status: 'WAITING_PROOF_RECIPE', recertification_only: true,
      proof_recipe_mission_id: recipe?.id || null,
      required_proof: 'RUNTIME_RECEIPT_REQUIRED',
      next: 'Recette de vérification à implémenter avant toute recertification. La mission auxiliaire ne certifie pas ce point; ne pas appeler un outil arbitraire ni déduire une preuve du statut historique.' };
    }
    if (truth.items?.[item.id]?.truth === 'PARTIAL_LIVE' && supplementaryDiagnostic(item.id) &&
        hasCurrentDiagnostic(truth.items[item.id], capability)) {
      return { ...item, status: 'BLOCKED_EXTERNAL', mode: 'VERIFY_RUNTIME', recertification_only: true,
        required_proof: 'ORIGINAL_RUNTIME_RECEIPTS_REQUIRED', verification_capability: capability,
        next: 'Diagnostic vérifié sur cette version. Les preuves du fonctionnement initial restent incomplètes. Le prochain cycle relira les reçus sans rejouer le diagnostic.' };
    }
    return { ...item, status: 'RECERTIFICATION_REQUIRED', mode: 'VERIFY_RUNTIME', recertification_only: true,
      required_proof: 'AUDITED_EXACT_DEPLOYMENT_RUNTIME_RESULT',
      verification_capability: capability,
      next: 'Exécuter la recette logicielle existante '+capability+' et conserver son reçu audité récent. Aucune réécriture de fonctionnalité ni acceptation physique implicite.' };
  });
  return [...items, ...recipeWork];
}

export function isAcceptedRuntimeRecertificationJob(job, { now = Date.now() } = {}) {
  const proof = job?.result_json?.runtime_recertification;
  return job?.requested_by === 'mel-autonomy' && job.status === 'COMPLETED'
    && job.optional_context?.work_mode === 'VERIFY_RUNTIME'
    && proof?.schema === 'mel.roadmap-runtime-recertification/v1' && proof.status === 'VERIFIED'
    && proof.revision === ROADMAP_RECERTIFICATION_REVISION
    && proof.roadmap_id === job.optional_context.roadmap_id
    && proof.capability === ROADMAP_RECERTIFICATION_PROFILES[proof.roadmap_id]
    && typeof proof.capability === 'string'
    && /^[a-f0-9]{40}$/.test(String(proof.deployed_sha || ''))
    && /^[a-f0-9-]{36}$/.test(String(proof.execution_id || ''))
    && (typeof proof.audit_id === 'number' ? Number.isSafeInteger(proof.audit_id) && proof.audit_id > 0 : /^[A-Za-z0-9_-]{1,128}$/.test(String(proof.audit_id || '')))
    && Number.isSafeInteger(proof.at) && proof.at <= now && proof.at >= now-ROADMAP_TRUTH_WINDOW_MS
    && proof.external_acceptance_verified === false;
}

// A retained verification plan can outlive both its release and its last
// successful run. Re-read only the diagnostics bound to a deployment.
export async function readPlannedEvolutionTruth(env, roadmap) {
  const items = roadmap?.filter(row => requiresRuntimeReceipt(row?.id) && row.mode === 'VERIFY_RUNTIME');
  if (!items?.length || !env?.DB) return null;
  return computeRoadmapTruth(env.DB, [{ items }], { deployedSha: env.MEL_DEPLOYED_GIT_SHA });
}

// A valid historical receipt can still belong to an earlier deployment.
// Revision-bound diagnostics need the exact job joined to its live audit.
// Only computeRoadmapTruth binds these two records to the running revision.
export function isCurrentRuntimeRecertificationJob(job, truth, { now = Date.now() } = {}) {
  if (!isAcceptedRuntimeRecertificationJob(job, { now })) return false;
  const receipt = job.result_json.runtime_recertification;
  if (!requiresRuntimeReceipt(receipt.roadmap_id)) return true;
  const item = truth?.items?.[receipt.roadmap_id];
  return Boolean(job.id) && truth?.available === true && item?.truth === 'VERIFIED_LIVE'
    && hasCurrentDiagnostic(item, receipt.capability, job);
}

export async function executeRuntimeRecertification(env, repository, job, { createRuntime = null, now = Date.now() } = {}) {
  const id = job?.optional_context?.roadmap_id;
  const capability = ROADMAP_RECERTIFICATION_PROFILES[id];
  if (job?.requested_by !== 'mel-autonomy' || job.optional_context?.work_mode !== 'VERIFY_RUNTIME' || !capability)
    throw Object.assign(new Error('ROADMAP_RECERTIFICATION_RECIPE_REQUIRED'), { code: 'ROADMAP_RECERTIFICATION_RECIPE_REQUIRED' });
  if (job.status !== 'PLANNING') return { status: 'BLOCKED', job, code: 'ROADMAP_RECERTIFICATION_ADMISSION_REQUIRED' };
  const control = await getAutonomyControl(env?.DB);
  if (control.paused || control.max_autonomy !== true || control.repair || control.repair_invalid)
    return { status: 'BLOCKED', job, code: 'ROADMAP_RECERTIFICATION_OWNER_CONTROL' };
  const compiled = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? String(MEL_DEPLOYED_GIT_SHA || '') : '';
  const sha = String(compiled || env?.MEL_DEPLOYED_GIT_SHA || '').toLowerCase();
  if (!/^[a-f0-9]{40}$/.test(sha)) return { status: 'BLOCKED', job, code: 'ROADMAP_RECERTIFICATION_DEPLOYMENT_REQUIRED' };
  try {
    const factory = createRuntime || (await import('../core/orchestrator/gen2-runtime.js')).createGen2Runtime;
    const { bus } = await factory({ env });
    const record = bus.describe(capability);
    if (record.provider !== 'core' || record.category !== 'diagnostic' || record.risk !== 'LOW'
        || record.enabled !== true || record.permissions?.length !== 0)
      throw Object.assign(new Error('ROADMAP_RECERTIFICATION_UNSAFE_RECIPE'), { code: 'ROADMAP_RECERTIFICATION_UNSAFE_RECIPE' });
    const result = await bus.executeDetailed(capability, {}, { owner: 'mel-autonomy', permissions: [], requestId: job.id });
    if (result.output?.ok !== true) throw Object.assign(new Error('ROADMAP_RECERTIFICATION_RESULT_NOT_VERIFIED'), { code: 'ROADMAP_RECERTIFICATION_RESULT_NOT_VERIFIED' });
    if (id === 'MEL-AUG-02' && (result.output.negative_checks !== 7 ||
        !Number.isSafeInteger(result.output.authorized_providers) || result.output.authorized_providers < 1))
      throw Object.assign(new Error('ZERO_EURO_RUNTIME_GUARD_FAILED'), {code:'ZERO_EURO_RUNTIME_GUARD_FAILED'});
    if (id === 'GEN2-22' && (result.output.scope !== 'local-receipts' ||
        result.output.source_sha !== sha || result.output.matching_transcript !== true))
      throw Object.assign(new Error('VOICE_PROOF_UNBOUND'), {code:'VOICE_PROOF_UNBOUND'});
    if (id === 'MEL-EVOL-03' && (result.output.scope !== 'deployed' || result.output.source_sha !== sha ||
        result.output.cycles !== 2 || result.output.unchanged_blocked !== true ||
        !Number.isSafeInteger(result.output.cases) || result.output.cases < 7))
      throw Object.assign(new Error('EVOLUTION_PROOF_UNBOUND'), {code:'EVOLUTION_PROOF_UNBOUND'});
    // Audit logging is best-effort elsewhere: this acceptance must prove its
    // own exact execution persisted, not reuse any old success for this tool.
    const audit = await env.DB.prepare(`SELECT id FROM audit_logs WHERE action='capability_bus'
      AND json_valid(details_json) AND json_extract(details_json,'$.event_id')=?
      AND json_extract(details_json,'$.capability')=? AND json_extract(details_json,'$.status')='SUCCEEDED'
      AND created_at>=? ORDER BY created_at DESC LIMIT 1`).bind(result.execution_id, capability, now).first();
    if (!audit?.id) throw Object.assign(new Error('ROADMAP_RECERTIFICATION_AUDIT_REQUIRED'), { code: 'ROADMAP_RECERTIFICATION_AUDIT_REQUIRED' });
    const proof = { schema: 'mel.roadmap-runtime-recertification/v1', status: 'VERIFIED',
      revision: ROADMAP_RECERTIFICATION_REVISION, roadmap_id: id, capability,
      deployed_sha: sha, execution_id: result.execution_id, audit_id: audit.id, at: now,
      external_acceptance_verified: false };
    const updated = await repository.update(job.id, { status: 'COMPLETED', error: null,
      result_json: { ...(job.result_json || {}), runtime_recertification: proof } }, { expected: job });
    return { status: 'VERIFIED', job: updated, code: null };
  } catch (error) {
    if (error?.code === 'JOB_UPDATE_CONFLICT') throw error;
    const code = /^[A-Z0-9_]{1,100}$/.test(String(error?.code || '')) ? error.code : 'ROADMAP_RECERTIFICATION_FAILED';
    const updated = await repository.update(job.id, { status: 'FAILED', error: code,
      result_json: { ...(job.result_json || {}), runtime_recertification: {
        status: 'FAILED', roadmap_id: id, capability, at: now, deployed_sha: sha, code,
      } } }, { expected: job });
    return { status: 'FAILED', job: updated, code };
  }
}
