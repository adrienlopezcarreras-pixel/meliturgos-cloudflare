import {isMax2ReceiptMission} from '../evolution/max2-owner-cutover.js';
import { D1DevJobRepository } from '../dev/d1-dev-job-repository.js';
import { listPendingRuntimeTeacherRequests, teacherBridgePublicView } from './runtime-teacher-bridge.js';
import { isSupervisedAutonomyJob } from '../evolution/autonomy-supervisor.js';
import { readAutonomyLaunchReadinessPublicCache } from '../evolution/launch-readiness.js';

const TERMINAL = new Set(['COMPLETED', 'COMMITTED', 'CANCELLED', 'FAILED']);
const PUBLIC_PATHS = new Set(['/api/teacher/pending', '/api/teacher/status', '/api/teacher/work', '/api/teacher/bridge.txt', '/api/teacher/launch-readiness']);
const SECRET_VALUE = /(bearer\s+[a-z0-9._~+/=-]{8,}|\bsk-[a-z0-9_-]{8,}|\bgh[pousr]_[a-z0-9]{12,}|(?:api[_ -]?key|token|password|secret|cookie|otp)\s*[:=]\s*[^\s,;]{6,})/gi;
const SHA40 = /^[0-9a-f]{40}$/i;
const SAFE_DIAGNOSTIC_CODE = /^[A-Z0-9_]{1,80}$/;
const SAFE_TECH_ID = /^[A-Za-z0-9@._:/+\-]{1,220}$/;
const SECRETISH_ID = /(password|secret|cookie|otp|bearer|api[_-]?key|access[_-]?token|refresh[_-]?token)/i;

function redactPlanText(value) {
  return String(value || '').replace(SECRET_VALUE, '[REDACTED]').slice(0, 12000);
}

function safeTechId(value) {
  const text = String(value || '').trim();
  if (!text || !SAFE_TECH_ID.test(text) || SECRETISH_ID.test(text)) return null;
  return text;
}

function publicDiagnosticCode(job) {
  const code = String(job?.result_json?.implementation_planning_diagnostic?.code || '').trim();
  return SAFE_DIAGNOSTIC_CODE.test(code) ? code : null;
}

function currentTeacherMetadata(job) {
  const bridge = job?.result_json?.teacher_bridge || null;
  if (!bridge) return { teacher_status: null, request_id: null, verdict: null };
  return {
    teacher_status: bridge.status || null,
    request_id: bridge.request?.request_id || bridge.review?.request_id || null,
    verdict: bridge.review?.verdict || null,
  };
}

/**
 * Public proof metadata for internally generated roadmap work only.
 * It deliberately exposes no goal, prompt, Council answer text, synthesis text,
 * inspection content, owner-chat work, credentials or arbitrary context. The
 * external Teacher gets only enough provenance to verify that the live
 * zero-cost Council genuinely ran and covered the mandatory specialist roles.
 */
function safeCouncilEvidence(job) {
  if (job?.requested_by !== 'mel-autonomy') return null;
  const council = job?.plan_json?.preflight?.council;
  if (!council || council.status !== 'COMPLETE') return null;

  const responses = Array.isArray(council.responses) ? council.responses : [];
  const models = responses.map((row) => {
    const answer = row?.answer || {};
    const provenance = answer?.provenance || {};
    const item = {
      member: safeTechId(row?.member),
      provider_id: safeTechId(answer?.provider_id),
      provider: safeTechId(provenance?.provider),
      model: safeTechId(provenance?.model),
      role: safeTechId(answer?.role || provenance?.council_role),
    };
    return Object.values(item).some(Boolean) ? item : null;
  }).filter(Boolean).slice(0, 24);

  const attempted = (Array.isArray(council.providers_attempted) ? council.providers_attempted : [])
    .map(safeTechId).filter(Boolean).slice(0, 24);
  const succeeded = (Array.isArray(council.providers_succeeded) ? council.providers_succeeded : [])
    .map(safeTechId).filter(Boolean).slice(0, 24);
  const requiredRoles = (Array.isArray(council.required_roles_attempted) ? council.required_roles_attempted : [])
    .map(safeTechId).filter(Boolean).slice(0, 16);
  const succeededRoles = (Array.isArray(council.required_roles_succeeded) ? council.required_roles_succeeded : [])
    .map(safeTechId).filter(Boolean).slice(0, 16);
  const synthesis = council.synthesis && typeof council.synthesis === 'object'
    ? {
        status: safeTechId(council.synthesis.status),
        coordinator: council.synthesis.coordinator === 'MEL' ? 'MEL' : null,
        provider_id: safeTechId(council.synthesis.provider_id),
        provider: safeTechId(council.synthesis.provenance?.provider),
        model: safeTechId(council.synthesis.provenance?.model),
      }
    : null;

  return {
    status: 'COMPLETE',
    budget_policy: council?.context?.budget_policy === 'ZERO_ADDED_COST_FAIL_CLOSED'
      ? 'ZERO_ADDED_COST_FAIL_CLOSED'
      : null,
    providers_attempted: attempted,
    providers_succeeded: succeeded,
    responses: models,
    required_roles: requiredRoles,
    required_roles_succeeded: succeededRoles,
    all_required_roles_satisfied: council.all_required_roles_satisfied === true,
    synthesis,
    teacher_required: council.teacher_required === true,
    content_exposed: false,
  };
}

function summarizePublicJob(job) {
  if (!job) return null;
  const teacher = currentTeacherMetadata(job);
  const proposal = job?.result_json?.implementation_proposal || null;
  const councilEvidence = safeCouncilEvidence(job);
  return {
    job_id: String(job.id || ''),
    requested_by: job.requested_by === 'owner-chat' ? 'owner-chat' : 'mel-autonomy',
    status: String(job.status || ''),
    roadmap_id: job?.optional_context?.roadmap_id || null,
    teacher_status: teacher.teacher_status,
    request_id: teacher.request_id,
    verdict: teacher.verdict,
    implementation_proposal_ready: proposal?.status === 'READY',
    implementation_models: proposal?.status === 'READY' && Array.isArray(proposal.providers_attempted) ? proposal.providers_attempted.length : 0,
    implementation_diagnostic_code: publicDiagnosticCode(job),
    ...(councilEvidence ? { council_evidence: councilEvidence } : {}),
  };
}

function summarizeAutonomyJobs(jobs = []) {
  const autonomy = jobs.filter(isSupervisedAutonomyJob);
  const active = autonomy.filter((job) => !TERMINAL.has(String(job.status || '').toUpperCase()));
  const current = active
    .slice()
    .sort((a, b) => {
      const ownerA = a?.requested_by === 'owner-chat' ? 0 : 1;
      const ownerB = b?.requested_by === 'owner-chat' ? 0 : 1;
      return ownerA - ownerB || Number(a.created_at || 0) - Number(b.created_at || 0);
    })[0] || null;
  const internalCurrent = active
    .filter((job) => job?.requested_by === 'mel-autonomy')
    .slice()
    .sort((a, b) => {
      const passiveA = String(a?.status || '').toUpperCase() === 'WAITING_TEACHER' ? 1 : 0;
      const passiveB = String(b?.status || '').toUpperCase() === 'WAITING_TEACHER' ? 1 : 0;
      return passiveA - passiveB || Number(a.created_at || 0) - Number(b.created_at || 0) || String(a?.id || '').localeCompare(String(b?.id || ''));
    })[0] || null;
  return {
    total: autonomy.length,
    active_count: active.length,
    owner_requested_count: autonomy.filter((job) => job?.requested_by === 'owner-chat').length,
    waiting_teacher_count: autonomy.filter((job) => String(job.status || '').toUpperCase() === 'WAITING_TEACHER').length,
    teacher_approved_count: autonomy.filter((job) => String(job.status || '').toUpperCase() === 'TEACHER_APPROVED').length,
    completed_count: autonomy.filter((job) => ['COMPLETED', 'COMMITTED'].includes(String(job.status || '').toUpperCase())).length,
    failed_count: autonomy.filter((job) => String(job.status || '').toUpperCase() === 'FAILED').length,
    current: summarizePublicJob(current),
    internal_current: summarizePublicJob(internalCurrent),
  };
}

function minimizePending(rows) {
  return teacherBridgePublicView(rows).map((item) => ({
    request_id: item.request_id,
    type: item.type,
    created_at: item.created_at,
    job_id: item.job_id,
    stage: item.stage,
    candidate: item.candidate,
    patch_summary: item.patch_summary,
    tests: item.tests,
    unknowns: item.unknowns,
    requested_review: item.requested_review,
    provenance: item.provenance,
  }));
}

function safeInternalWorkPackage(jobs = []) {
  const eligible = jobs
    // A public legacy work package instructs an external Teacher to apply
    // code. MAX2 has its own receipt/owner/Bridge claim fence instead.
    .filter((job) => !isMax2ReceiptMission(job))
    .filter((job) => job?.requested_by === 'mel-autonomy')
    .filter((job) => String(job?.status || '').toUpperCase() === 'TEACHER_APPROVED')
    .filter((job) => Boolean(job?.optional_context?.roadmap_id))
    .filter((job) => job?.result_json?.teacher_bridge?.status === 'ANSWERED')
    .filter((job) => job?.result_json?.teacher_bridge?.review?.verdict === 'APPROVE_PLAN')
    .filter((job) => job?.result_json?.implementation_proposal?.status === 'READY')
    .filter((job) => SHA40.test(String(job?.result_json?.implementation_proposal?.candidate_sha || '')))
    .sort((a, b) => Number(a.created_at || 0) - Number(b.created_at || 0));
  const job = eligible[0];
  if (!job) return null;

  const bridge = job.result_json.teacher_bridge;
  const proposal = job.result_json.implementation_proposal;
  const requestId = String(bridge?.request?.request_id || '');
  if (!requestId || String(proposal.teacher_request_id || '') !== requestId) return null;
  if (!String(proposal.candidate_branch || '').startsWith('candidate/')) return null;

  return {
    kind: 'MEL_INTERNAL_WORK_PACKAGE',
    schema_version: 1,
    job_id: String(job.id || ''),
    request_id: requestId,
    roadmap_id: String(job.optional_context.roadmap_id || ''),
    priority: String(job.optional_context.priority || 'P0'),
    candidate_branch: String(proposal.candidate_branch || ''),
    candidate_sha: String(proposal.candidate_sha || ''),
    created_at: proposal.created_at || null,
    inspected_files: Array.isArray(proposal.inspected_files)
      ? proposal.inspected_files.map((row) => ({ path: String(row?.path || '').slice(0, 500), sha: String(row?.sha || '').slice(0, 100) })).filter((row) => row.path).slice(0, 8)
      : [],
    providers_attempted: Array.isArray(proposal.providers_attempted) ? proposal.providers_attempted.length : 0,
    selected_model: String(proposal.selected?.model || '').slice(0, 200),
    plan: redactPlanText(proposal.selected?.text || ''),
    next: 'APPLY_SMALLEST_CANDIDATE_DIFF_THEN_VERIFY_FULL_CANDIDATE_CI',
    production_deploy_allowed: false,
    owner_intervention_required: false,
  };
}

function safeLaunchReadiness(readiness) {
  return {
    ok: readiness?.ok === true,
    status: readiness?.status || 'NO_GO',
    launch_ready: readiness?.launch_ready === true,
    candidate_branch: readiness?.candidate_branch || null,
    candidate_sha: readiness?.candidate_sha || null,
    gates: readiness?.gates || {},
    blockers: Array.isArray(readiness?.blockers) ? readiness.blockers.slice(0, 20) : [],
    failure_hygiene: {
      ok: readiness?.failure_hygiene?.ok === true,
      historical_failed_count: Number(readiness?.failure_hygiene?.historical_failed_count || 0),
      retry_cap: Number(readiness?.failure_hygiene?.retry_cap || 0),
      quarantined_roadmap_ids: Array.isArray(readiness?.failure_hygiene?.quarantined_roadmap_ids)
        ? readiness.failure_hygiene.quarantined_roadmap_ids.slice(0, 30)
        : [],
      unbounded_failed_count: Number(readiness?.failure_hygiene?.unbounded_failed_count || 0),
      code: readiness?.failure_hygiene?.code || null,
    },
    restore: {
      ok: readiness?.restore?.ok === true,
      status: readiness?.restore?.status || null,
      snapshot_id: readiness?.restore?.snapshot_id || null,
    },
    shardvault: {
      ok: readiness?.shardvault?.ok === true,
      status: readiness?.shardvault?.status || null,
      paused: readiness?.shardvault?.paused === true,
      temporary: readiness?.shardvault?.temporary === true,
      resume_condition: readiness?.shardvault?.resume_condition || null,
      recoverable: readiness?.shardvault?.recoverable === true,
      active_external_count: Number(readiness?.shardvault?.active_external_count || 0),
      external_code_status: readiness?.shardvault?.external_code_status || null,
      external_code_endpoints: Number(readiness?.shardvault?.external_code_endpoints || 0),
      target_count: Number(readiness?.shardvault?.target_count || 7),
      release_quorum: Number(readiness?.shardvault?.release_quorum || 5),
      code_reconstruction_verified: readiness?.shardvault?.code_reconstruction_verified === true,
      repair_pending: readiness?.shardvault?.repair_pending === true,
    },
    invariants: readiness?.invariants || {},
    evaluated_at: readiness?.evaluated_at || null,
    exposes_secrets: false,
    exposes_memory: false,
    mutation_allowed: false,
  };
}

function bridgeSnapshot(pending, jobs, localOnly=false) {
  const work = localOnly ? null : safeInternalWorkPackage(jobs);
  return {
    ok: true,
    channel: 'github-teacher-bridge',
    pending,
    autonomy: summarizeAutonomyJobs(jobs),
    work,
    work_available: Boolean(work),
    exposes_secrets: false,
    exposes_goals: false,
    exposes_owner_chat_work: false,
    exposes_internal_implementation_text: Boolean(work),
    mutation_allowed: false,
  };
}

/**
 * Deliberately public, read-only and aggressively minimized so the external
 * ChatGPT Teacher can discover pending technical requests without receiving a
 * MEL secret. Opaque job/request ids and roadmap ids are exposed for reliable
 * correlation; free-form owner goals/objectives, council answer/synthesis text,
 * inspection contents and all owner-chat implementation plans remain private.
 * For internally generated roadmap work, sanitized Council provenance metadata
 * may be exposed so the Teacher can verify live provider/model/role coverage.
 *
 * /api/teacher/work exposes at most one implementation plan, only when the job
 * was generated internally from the public MEL roadmap (`mel-autonomy`) and a
 * correlated Teacher approval already exists. Owner-chat jobs are never
 * eligible for this public work-package endpoint.
 *
 * /api/teacher/bridge.txt is the same sanitized read-only bridge represented as
 * plain text. It exists for generic browser/extractor clients that do not
 * reliably preserve application/json response bodies; it grants no mutation
 * capability and contains no additional fields beyond the safe public views.
 */
export async function maybeHandlePublicTeacherBridge(request, env, { repository = null } = {}) {
  if (request.method !== 'GET') return null;
  const url = new URL(request.url);
  if (!PUBLIC_PATHS.has(url.pathname)) return null;

  const jsonHeaders = {
    'cache-control': 'no-store, max-age=0',
    'content-type': 'application/json; charset=utf-8',
    'x-content-type-options': 'nosniff',
  };

  if (url.pathname === '/api/teacher/launch-readiness') {
    const cached = await readAutonomyLaunchReadinessPublicCache(env);
    if (cached?.ok !== true || !cached?.readiness) {
      return new Response(JSON.stringify({
        ok: false,
        status: cached?.status || 'PUBLIC_LAUNCH_READINESS_CACHE_UNAVAILABLE',
        launch_ready: false,
        candidate_sha: cached?.candidate_sha || null,
        expected_sha: cached?.expected_sha || null,
        blockers: [cached?.status || 'PUBLIC_LAUNCH_READINESS_CACHE_UNAVAILABLE'],
        proof_source: 'internal-exact-sha-cache',
        mutation_allowed: false,
        exposes_secrets: false,
        exposes_memory: false,
      }), {
        status: 503,
        headers: jsonHeaders,
      });
    }
    return new Response(JSON.stringify({
      ...safeLaunchReadiness(cached.readiness),
      proof_source: 'internal-exact-sha-cache',
      cache_schema: cached.cache_schema || null,
      cache_age_ms: Number(cached.cache_age_ms || 0),
    }), {
      status: 200,
      headers: jsonHeaders,
    });
  }

  const repo = repository || new D1DevJobRepository(env?.DB);
  const localOnly=env?.MEL_AUTONOMY_ENGINE==='MAX2_ONLY';
  const [pendingRows, jobs] = await Promise.all([
    listPendingRuntimeTeacherRequests(repo, { limit: 20,localOnly }),
    repo.list(),
  ]);
  const pending = minimizePending(pendingRows);
  const autonomy = summarizeAutonomyJobs(jobs);

  if (url.pathname === '/api/teacher/bridge.txt') {
    const snapshot = bridgeSnapshot(pending, jobs,localOnly);
    return new Response(`${JSON.stringify(snapshot, null, 2)}\n`, {
      status: 200,
      headers: {
        'cache-control': 'no-store, max-age=0',
        'content-type': 'text/plain; charset=utf-8',
        'x-content-type-options': 'nosniff',
      },
    });
  }

  if (url.pathname === '/api/teacher/status') {
    return new Response(JSON.stringify({
      ok: true,
      channel: 'github-teacher-bridge',
      pending_count: pending.length,
      autonomy,
      internal_work_package_ready: !localOnly && Boolean(safeInternalWorkPackage(jobs)),
      exposes_secrets: false,
      exposes_goals: false,
      exposes_implementation_text: false,
      exposes_owner_chat_work: false,
      mutation_allowed: false,
    }), { status: 200, headers: jsonHeaders });
  }

  if (url.pathname === '/api/teacher/work') {
    const work = localOnly ? null : safeInternalWorkPackage(jobs);
    return new Response(JSON.stringify({
      ok: true,
      channel: 'github-teacher-bridge',
      work,
      work_available: Boolean(work),
      exposes_secrets: false,
      exposes_goals: false,
      exposes_owner_chat_work: false,
      exposes_internal_implementation_text: Boolean(work),
      owner_chat_exposed: false,
      mutation_allowed: false,
    }), { status: 200, headers: jsonHeaders });
  }

  return new Response(JSON.stringify({
    ok: true,
    channel: 'github-teacher-bridge',
    pending,
    autonomy,
    exposes_secrets: false,
    exposes_goals: false,
    exposes_implementation_text: false,
    exposes_owner_chat_work: false,
    mutation_allowed: false,
  }), { status: 200, headers: jsonHeaders });
}

export { summarizeAutonomyJobs, safeCouncilEvidence, safeInternalWorkPackage, redactPlanText, bridgeSnapshot, publicDiagnosticCode };
