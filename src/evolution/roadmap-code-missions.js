import { isAcceptedRoadmapCodeJob } from '../roadmap/roadmap-code-acceptance.js';
import { ROADMAP_RETIRED_IDS, isRemovedCouncilRoadmapId, roadmapContractRevision } from '../roadmap/roadmap-code-contracts.js';
import { unmetRoadmapPrerequisites } from '../roadmap/roadmap-dependencies.js';

export function roadmapCodeMissionContext(item) {
  if (!item?.id || isRemovedCouncilRoadmapId(item.id) || item.contract_revision !== roadmapContractRevision(item.id)) return {};
  return { ...(item.proof_recipe_only ? { proof_recipe_only: true, verification_target_id: item.verification_target_id } : {}), roadmap_contract_revision: item.contract_revision, code_paths: [...item.code_paths],
    test_paths: [...item.test_paths], acceptance: [...item.acceptance], max_attempts: 3 };
}

export function roadmapCodeMissionGoal(item) {
  return `[${item.id}] ${item.title}${item.next ? ` — ${item.next}` : ''}`
    + ` | MODE_TECHNIQUE ${item.mode || 'IMPLEMENT'} | PREUVE_REQUISE ${item.required_proof || 'DIFF_TESTS_EXACT_SHA_CI'}`
    + (item.verify_existing === false ? ' | VERIFY_EXISTING_INTERDIT' : '')
    + (Array.isArray(item.focus_symbols) && item.focus_symbols.length ? ` | FOCUS_CODE ${item.focus_symbols.join(' ')}` : '');
}

// A changed technical contract invalidates the old plan, never its archived
// evidence. Do not interrupt an executing Bridge, live review or committed CI.
export async function refreshRoadmapCodeMissions(repository, jobs, roadmap) {
  const refreshed = [];
  // Historical receipts are needed only when a stale contract is actually
  // refreshed. Avoid revalidating the whole archive during a no-op pass.
  let verifiedCodeIds;
  const safe = new Set(['QUEUED','TEACHER_APPROVED','COUNCIL_COMPLETE','REPAIR_REQUIRED','WAITING_TEACHER','WAITING_DEPENDENCY']);
  const executing = new Set(['RUNNING','IN_PROGRESS','CLAIMED','READY_FOR_REVIEW']);
  let roadmapById;
  for (const job of jobs) {
    // Historical and unrelated jobs cannot be refreshed. Their proof remains
    // available on demand, but no roadmap search is needed for them.
    if (job.requested_by !== 'mel-autonomy' || !safe.has(job.status)
        || executing.has(job.result_json?.dev_bridge?.status)) continue;
    // Removed Council has no replacement. Preserve the job and its evidence
    // unchanged until the owner reconciles historical work; never refresh it.
    if (isRemovedCouncilRoadmapId(job.optional_context?.roadmap_id)) continue;
    const replacement = ROADMAP_RETIRED_IDS[job.optional_context?.roadmap_id];
    if (replacement) {
      // Cancel obsolete scheduling only. Preserve all archived files, votes and receipts.
      const next = await repository.update(job.id, { status: 'CANCELLED', error: 'ROADMAP_ITEM_RETIRED',
        result_json: { ...(job.result_json || {}), roadmap_retirement: {
          replacement_id: replacement, observed_at: new Date().toISOString(), proof_transferred: false,
        } },
      }, { expected: job });
      refreshed.push(next.id);
      continue;
    }
    // Preserve Array.find's first match if an injected roadmap has duplicate IDs.
    if (!roadmapById) {
      roadmapById = new Map();
      for (const row of roadmap) if (!roadmapById.has(row.id)) roadmapById.set(row.id, row);
    }
    const item = roadmapById.get(job.optional_context?.roadmap_id);
    if (!item || item.contract_revision !== roadmapContractRevision(item.id)
        || ['DONE_VERIFIED','VERIFIED','ACCEPTED'].includes(item.status)
        || job.optional_context?.roadmap_contract_revision === item.contract_revision) continue;
    const result = { ...(job.result_json || {}) };
    result.superseded_code_contract = { goal: job.goal, revision: job.optional_context?.roadmap_contract_revision || null,
      plan: job.plan_json, files: job.files_json, tests: job.tests_json, patch: job.patch_json,
      teacher_bridge: result.teacher_bridge || null, implementation: result.implementation_proposal || null,
      bridge: result.dev_bridge || null, deferral: result.autonomy_deferral || null,
      runtime_retry: result.runtime_retry || null, error: job.error || null,
      last_teacher_review: result.last_teacher_review || null, completion: result.autonomy_completion || null,
      code_acceptance: result.roadmap_code_acceptance || null, at: Date.now() };
    for (const key of ['teacher_bridge','implementation_proposal','bridge_preparation','bridge_package','dev_bridge',
      'autonomy_deferral','council_model_exclusions','runtime_retry','candidate_ci_failure',
      'last_teacher_review','last_teacher_stale','repair_cycle','verify_existing','autonomy_completion','roadmap_code_acceptance']) delete result[key];
    verifiedCodeIds ??= jobs.filter(isAcceptedRoadmapCodeJob).map(job => job.optional_context.roadmap_id);
    const pending = unmetRoadmapPrerequisites(item, roadmap, verifiedCodeIds);
    if (pending.length || job.status === 'WAITING_DEPENDENCY')
      result.dependency_wait = { previous_status: 'QUEUED', prerequisites: pending, observed_at: new Date().toISOString() };
    const next = await repository.update(job.id, { status: pending.length || job.status === 'WAITING_DEPENDENCY' ? 'WAITING_DEPENDENCY' : 'QUEUED',
      goal: roadmapCodeMissionGoal(item), optional_context: { ...(job.optional_context || {}),
        ...roadmapCodeMissionContext(item), work_mode: item.mode, required_proof: item.required_proof, depends_on: [...item.depends_on] },
      plan_json: null, files_json: [], tests_json: [], patch_json: null, approval_status: 'PENDING', result_json: result, error: null,
    }, { expected: job });
    refreshed.push(next.id);
  }
  return refreshed;
}
