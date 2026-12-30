import { permissionBrokerDeviceAllowed } from '../core/security.js';
import { D1DevJobRepository } from '../dev/d1-dev-job-repository.js';
import { getAutonomyControl, isLegacyOwnerMaxStop } from '../evolution/autonomy-control.js';
import { MAINTENANCE_FENCE_ID, readMaintenanceFence } from '../maintenance/maintenance-gate.js';
import { planSha256 } from '../portability/atomic-dispatch.mjs';
import { prepareRoadmapTask } from './roadmap-task.js';
import { admittedPromptSha } from './context-budget.js';
import { auditEditContract, auditContractForTask, auditProposalMatches } from './audit-edit-contracts.js';

const nowSql = "(CAST(strftime('%s','now') AS INTEGER)*1000+CAST(substr(strftime('%f','now'),4,3) AS INTEGER))";
const denied = code => ({ ok: false, code, sql: '', bindings: [] });
export const isMax3Command = plan => plan?.origin_engine === 'MAX3';

// The declaration selects this fence; the persisted assignment and exact
// command receipt, not the declaration, establish its authority.
export async function readMax3CommandFence({ env, row, plan, mode = 'running', reservation = null } = {}) {
  try {
    if (env?.MEL_AUTONOMY_ENGINE !== 'MAX3_ONLY' || env?.MAX3_ASSIGNMENT_ENABLED !== 'true' ||
        env?.MAX3_CODER_ENABLED !== 'true') return denied('MAX3_CODER_DISABLED');
    const p = plan?.steps?.[0]?.payload;
    const digest = String(env.MAX3_MIMO_MODEL_DIGEST || '');
    const action = plan?.steps?.[0]?.action;
    const isGit = action === 'sovereignty.source_control.max3_audit';
    if (!isMax3Command(plan) || plan.schema !== 'mel.sovereignty.local-command/v1' ||
        plan.internal_executor !== true || plan.owner_authorized !== true ||
        !Array.isArray(plan.steps) || plan.steps.length !== 1 ||
        (!isGit && action !== 'sovereignty.ai.invoke') ||
        (!isGit && (p?.model !== 'mimo-v2.6:9b-q4_K_M' || !/^[a-f0-9]{64}$/.test(digest) ||
        p.model_digest !== digest || p.local_only !== true)) ||
        (!isGit && !['light', 'balanced', 'performance'].includes(p.required_compute_profile)) ||
        typeof p.max3_job_id !== 'string' || typeof row?.id !== 'string' ||
        typeof row.device_id !== 'string' || typeof row.session_id !== 'string' ||
        typeof row.plan_json !== 'string' || JSON.stringify(JSON.parse(row.plan_json)) !== JSON.stringify(plan) ||
        !Number.isSafeInteger(p.owner_inference_deadline_ms) ||
        (mode === 'result' ? row.status !== 'SUCCEEDED' || !Number.isSafeInteger(row.finished_at) ||
          row.finished_at > p.owner_inference_deadline_ms : p.owner_inference_deadline_ms <= Date.now()) ||
        !['running', 'result', 'reserve'].includes(mode) || (mode !== 'reserve' && reservation !== null))
      return denied('MAX3_COMMAND_INVALID');
    const db = env.DB;
    const raw = await db.prepare('SELECT * FROM dev_jobs WHERE id=?').bind(p.max3_job_id).first();
    if (!raw || raw.status !== 'MAX3_ASSIGNED' || raw.requested_by !== 'mel-autonomy')
      return denied('MAX3_ASSIGNMENT_REQUIRED');
    const result = JSON.parse(raw.result_json), assignment = result?.max3_assignment;
    const receiptKey = isGit ? 'max3_git' : 'max3_coder';
    // A bound plan cannot become a legacy unbound command by disabling the
    // feature or deleting its checkpoint. The plan hash is itself receipt-bound.
    if (!isGit && (Object.hasOwn(p, 'max3_context_sha256') ||
        Object.hasOwn(result, 'max3_checkpoint') || env.MAX3_ORCHESTRATOR_ENABLED === 'true')) {
      const digest = admittedPromptSha(result.max3_checkpoint, p.messages, { requirePending: mode === 'reserve' });
      if (!digest || p.max3_context_sha256 !== digest)
        return denied('MAX3_CODER_CONTEXT_PROOF_INVALID');
    }
    // Reservation uses the same plan/authority fence as dispatch but checks
    // the proposed receipt before it exists. An occupied slot is immutable.
    if (mode === 'reserve' && (!reservation || Object.hasOwn(result || {}, receiptKey) ||
        reservation.action !== action || !Number.isSafeInteger(reservation.prepared_at) ||
        reservation.prepared_at > Date.now() || reservation.prepared_at >= reservation.deadline_at))
      return denied('MAX3_COMMAND_RESERVATION_INVALID');
    const receipt = mode === 'reserve' ? reservation : result?.[receiptKey];
    const owner = String(env.MEL_PERMISSION_OWNER_ID || env.MELITURGOS_USER || '');
    if (!assignment || assignment.owner !== owner || assignment.device_id !== row.device_id ||
        assignment.repository !== String(env.MEL_GITHUB_REPOSITORY || '') ||
        assignment.base_ref !== String(env.MEL_GITHUB_BRANCH || 'candidate/mel-clean-autonomy') ||
        assignment.job_created_at !== raw.created_at ||
        !permissionBrokerDeviceAllowed(env, { owner, actor: String(env.MELITURGOS_USER || '') }, row.device_id))
      return denied('MAX3_ASSIGNMENT_INVALID');
    const task = await prepareRoadmapTask(new D1DevJobRepository(db), raw.id);
    if (JSON.stringify(task) !== JSON.stringify(assignment.task))
      return denied('MAX3_ASSIGNMENT_STALE');
    if (isGit && (typeof env.MAX3_GIT_SIGNER_FINGERPRINT !== 'string' ||
        env.MAX3_GIT_SIGNER_FINGERPRINT !== env.MAX3_GIT_SIGNER_FINGERPRINT.trim() ||
        !/^(?:SHA256:[A-Za-z0-9+/]{43}|[A-F0-9]{40}|[A-F0-9]{64})$/.test(env.MAX3_GIT_SIGNER_FINGERPRINT) ||
        p.max3_signer_fingerprint !== env.MAX3_GIT_SIGNER_FINGERPRINT))
      return denied('MAX3_GIT_SIGNER_REQUIRED');
    const audit=auditContractForTask(task);
    if (!isGit && ((auditEditContract(task.roadmapId) && !audit) ||
        (audit ? (p.max3_roadmap_id!==audit.roadmapId || p.max3_base_sha===undefined) :
          (p.max3_roadmap_id!==undefined || p.max3_base_sha!==undefined))))
      return denied('MAX3_CODER_EDIT_SCOPE_INVALID');
    if (isGit && (!audit || p.max3_roadmap_id!==audit.roadmapId || !await auditProposalMatches(audit,p.proposal) ||
        p.repository !== assignment.repository || p.branch !== assignment.base_ref ||
        !result?.max3_coder_result?.proposal ||
        JSON.stringify(p.proposal) !== JSON.stringify(result.max3_coder_result.proposal) ||
        p.max3_base_sha !== p.proposal.base_sha || p.max3_worker_sha !== p.proposal.worker_sha))
      return denied('MAX3_GIT_PROPOSAL_INVALID');
    if (!receipt || receipt.command_id !== row.id ||
        receipt.device_id !== row.device_id || receipt.session_id !== row.session_id ||
        receipt.plan_sha256 !== await planSha256(row.plan_json) ||
        receipt.deadline_at !== p.owner_inference_deadline_ms)
      return denied('MAX3_COMMAND_RECEIPT_INVALID');
    const control = await getAutonomyControl(db);
    if (!control || control.paused || control.owner_stopped || isLegacyOwnerMaxStop(control) ||
        control.max_autonomy !== true || control.repair || control.repair_invalid ||
        control.owner_control_version !== assignment.owner_control_version ||
        (await readMaintenanceFence(db)).paused) return denied('MAX3_OWNER_STOPPED');
    if (p.max3_base_sha !== undefined &&
        (!/^[a-f0-9]{40}$/.test(p.max3_base_sha) || !/^[a-f0-9]{40}$/.test(p.max3_worker_sha || '') ||
         p.max3_worker_sha !== control.launch_approved_sha))
      return denied('MAX3_LAUNCH_CHANGED');

    const sql = ` AND EXISTS (SELECT 1 FROM dev_jobs j
      JOIN max3_authorizations a ON a.owner_id=?
      JOIN permission_device_bindings b ON b.owner_id=a.owner_id AND b.device_id=a.device_id
      JOIN computer_devices d ON d.id=b.device_id AND d.token_hash=b.token_hash
      JOIN json_each(a.scope_json) s
      WHERE j.id=? AND j.created_at=? AND j.updated_at=? AND j.status='MAX3_ASSIGNED'
        AND j.requested_by='mel-autonomy' AND j.goal=? AND j.optional_context=? AND j.result_json=?
        AND a.authorization_id=? AND a.device_id=? AND a.status='ACTIVE'
        AND a.repository=? AND a.base_ref=? AND s.key=? AND s.value=?
        AND b.revoked_at IS NULL AND d.halted=0 AND lower(d.platform)='windows'
        AND json_extract(d.metadata,'$.remote_access_enabled')=1
        ${isGit ? '' : `AND json_extract(d.metadata,'$.local_compute_enabled')=1
        AND json_extract(d.metadata,'$.local_compute_profile')=?`}
        ${mode === 'result' ? '' : `AND (${nowSql}-json_extract(d.metadata,'$.engine_heartbeat_at')) BETWEEN 0 AND 34999`})
      AND EXISTS (SELECT 1 FROM dev_bridge_state c WHERE c.bridge_id='mel-autonomy-control'
        AND c.status='MAX_AUTONOMY' AND json_valid(c.metadata_json)
        AND COALESCE(json_extract(c.metadata_json,'$.paused'),0)=0
        AND COALESCE(json_extract(c.metadata_json,'$.owner_stopped'),0)=0
        AND json_extract(c.metadata_json,'$.max_autonomy')=1
        AND json_extract(c.metadata_json,'$.owner_control_version')=?
        AND json_extract(c.metadata_json,'$.repair') IS NULL
        AND COALESCE(json_extract(c.metadata_json,'$.repair_invalid'),0)=0
        ${p.max3_base_sha !== undefined ? "AND json_extract(c.metadata_json,'$.launch_approved_sha')=?" : ''})
      AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND upper(status)='PAUSED')
      ${mode === 'result' ? '' : `AND ?>${nowSql}`}`;
    return { ok: true, required: true, sql, bindings: [
      owner, raw.id, raw.created_at, raw.updated_at, raw.goal, raw.optional_context, raw.result_json,
      assignment.authorization_id, row.device_id, assignment.repository, assignment.base_ref,
      task.roadmapId, task.contractRevision, ...(isGit ? [] : [p.required_compute_profile]),
      assignment.owner_control_version, ...(p.max3_base_sha !== undefined ? [p.max3_worker_sha] : []), MAINTENANCE_FENCE_ID,
      ...(mode === 'result' ? [] : [p.owner_inference_deadline_ms]),
    ], raw, assignment, task };
  } catch {
    return denied('MAX3_COMMAND_AUTHORITY_UNAVAILABLE');
  }
}


// The SQL fence is evaluated against the pre-reservation snapshot in the
// very UPDATE that records the receipt, not only in the later INSERT.
export async function persistMax3CommandReceipt({ env, job, receipt, sessionId, planJson } = {}) {
  try {
    const plan = JSON.parse(planJson);
    const row = { id: receipt.command_id, device_id: receipt.device_id, session_id: sessionId, plan_json: planJson };
    const fence = await readMax3CommandFence({ env, row, plan, mode: 'reserve', reservation: receipt });
    if (!fence.ok || fence.raw.id !== job.id || fence.raw.updated_at !== job.updated_at ||
        fence.raw.result_json !== JSON.stringify(job.result_json)) return false;
    const slot = plan.steps[0].action === 'sovereignty.source_control.max3_audit' ? 'max3_git' : 'max3_coder';
    const result = await env.DB.prepare(`UPDATE dev_jobs
      SET result_json=json_set(result_json,'$.${slot}',json(?)),updated_at=?
      WHERE id=? AND status='MAX3_ASSIGNED' AND updated_at=? AND result_json=?
        AND json_type(result_json,'$.${slot}') IS NULL ${fence.sql}`)
      .bind(JSON.stringify(receipt), Math.max(Date.now(), Number(fence.raw.updated_at) + 1),
        job.id, fence.raw.updated_at, fence.raw.result_json, ...fence.bindings).run();
    return Number(result?.meta?.changes) === 1;
  } catch { return false; }
}

// Source preparation precedes a command plan/receipt; it cannot use the
// command fence yet. Bind every outbound read to the exact assigned job and
// owner authority, including the mutable branch HEAD and raw reader fallback.
export function createMax3SourceFence({ env, job, workerSha, fetchImpl = fetch } = {}) {
  let refused = false;
  const deniedRead = () => Object.assign(new Error('MAX3_SOURCE_AUTHORITY_REVOKED'), { code:'MAX3_SOURCE_AUTHORITY_REVOKED' });
  async function allowed() {
    try {
      if (env?.MEL_AUTONOMY_ENGINE !== 'MAX3_ONLY' || env?.MAX3_ASSIGNMENT_ENABLED !== 'true' ||
          env?.MAX3_CODER_ENABLED !== 'true' || !/^[a-f0-9]{40}$/.test(workerSha || '')) return false;
      const db = env.DB;
      const raw = await db.prepare('SELECT * FROM dev_jobs WHERE id=?').bind(job.id).first();
      if (!raw || raw.status !== 'MAX3_ASSIGNED' || raw.requested_by !== 'mel-autonomy' ||
          raw.created_at !== job.created_at || raw.updated_at !== job.updated_at ||
          raw.result_json !== JSON.stringify(job.result_json)) return false;
      const assignment = JSON.parse(raw.result_json)?.max3_assignment;
      const owner = String(env.MEL_PERMISSION_OWNER_ID || env.MELITURGOS_USER || '');
      if (!assignment || assignment.owner !== owner || assignment.job_created_at !== raw.created_at ||
          assignment.repository !== String(env.MEL_GITHUB_REPOSITORY || '') ||
          assignment.base_ref !== String(env.MEL_GITHUB_BRANCH || 'candidate/mel-clean-autonomy') ||
          !permissionBrokerDeviceAllowed(env, { owner, actor:String(env.MELITURGOS_USER || '') }, assignment.device_id))
        return false;
      const task = await prepareRoadmapTask(new D1DevJobRepository(db), raw.id);
      if (JSON.stringify(task) !== JSON.stringify(assignment.task)) return false;
      const control = await getAutonomyControl(db);
      if (!control || control.paused || control.owner_stopped || isLegacyOwnerMaxStop(control) ||
          control.max_autonomy !== true || control.repair || control.repair_invalid ||
          control.owner_control_version !== assignment.owner_control_version ||
          control.launch_approved_sha !== workerSha || (await readMaintenanceFence(db)).paused) return false;
      // Recheck the observed assignment, binding and owner state in one read.
      // This is a gate before network I/O, not an atomic network/DB transaction.
      const current = await db.prepare(`SELECT 1 AS allowed FROM dev_jobs j
        JOIN max3_authorizations a ON a.owner_id=?
        JOIN permission_device_bindings b ON b.owner_id=a.owner_id AND b.device_id=a.device_id
        JOIN computer_devices d ON d.id=b.device_id AND d.token_hash=b.token_hash
        JOIN json_each(a.scope_json) s
        WHERE j.id=? AND j.created_at=? AND j.updated_at=? AND j.status='MAX3_ASSIGNED'
          AND j.requested_by='mel-autonomy' AND j.goal=? AND j.optional_context IS ? AND j.result_json=?
          AND a.authorization_id=? AND a.device_id=? AND a.status='ACTIVE'
          AND a.repository=? AND a.base_ref=? AND s.key=? AND s.value=?
          AND b.revoked_at IS NULL AND d.halted=0 AND lower(d.platform)='windows'
          AND EXISTS (SELECT 1 FROM dev_bridge_state c WHERE c.bridge_id='mel-autonomy-control'
            AND c.status='MAX_AUTONOMY' AND json_valid(c.metadata_json)
            AND COALESCE(json_extract(c.metadata_json,'$.paused'),0)=0
            AND COALESCE(json_extract(c.metadata_json,'$.owner_stopped'),0)=0
            AND json_extract(c.metadata_json,'$.max_autonomy')=1
            AND json_extract(c.metadata_json,'$.owner_control_version')=?
            AND json_extract(c.metadata_json,'$.launch_approved_sha')=?
            AND json_extract(c.metadata_json,'$.repair') IS NULL
            AND COALESCE(json_extract(c.metadata_json,'$.repair_invalid'),0)=0)
          AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND upper(status)='PAUSED')`)
        .bind(owner, raw.id, raw.created_at, raw.updated_at, raw.goal, raw.optional_context, raw.result_json,
          assignment.authorization_id, assignment.device_id, assignment.repository, assignment.base_ref,
          task.roadmapId, task.contractRevision, assignment.owner_control_version, workerSha, MAINTENANCE_FENCE_ID).first();
      return current?.allowed === 1;
    } catch { return false; }
  }
  async function assertAuthority() {
    if (refused || !await allowed()) {
      refused = true; // No fallback or reuse after any refusal in this operation.
      throw deniedRead();
    }
  }
  return {
    assertAuthority,
    fetch: async (...args) => {
      await assertAuthority();
      const response = await fetchImpl(...args);
      try { await assertAuthority(); }
      catch (error) {
        try { await response?.body?.cancel(); } catch { /* discard the response */ }
        throw error;
      }
      return response;
    },
  };
}
