import { createGitHubCodeReader } from '../capabilities/github-code-capabilities.js';
import { getAutonomyControl, isLegacyOwnerMaxStop } from '../evolution/autonomy-control.js';
import { MAINTENANCE_FENCE_ID, readMaintenanceFence } from '../maintenance/maintenance-gate.js';
import { runMax3Mission } from './orchestrator.js';
import { auditEditContract } from './audit-edit-contracts.js';

// Connects the MAX3 correction loop to the fenced runtime. The Companion round
// trips are asynchronous and polled: a pending step stops this call with
// WAITING and the next runtime tick resumes the same attempt from D1.
// Writing to dev_jobs.result_json while a command is in flight would invalidate
// its authority fence, so checkpoints are only written when they changed.

const PENDING = new Set(['MAX3_CODER_QUEUED', 'MAX3_CODER_RUNNING', 'MAX3_CODER_NOT_SUBMITTED',
  'MAX3_GIT_QUEUED', 'MAX3_GIT_RUNNING', 'MAX3_GIT_NOT_SUBMITTED',
  // Read-only failures before dispatch do not make a receipt uncertain and can be retried.
  'MAX3_CODER_SOURCE_UNAVAILABLE', 'MAX3_GIT_BASE_UNAVAILABLE']);
// A Git command can fail after writing its result ref. Without independent
// reconciliation its outcome is uncertain; never archive it and dispatch again.
const RETRYABLE = new Set(['MAX3_CODER_EDIT_INVALID', 'MAX3_CODER_FAILED']);

async function loadJob(db, id) {
  const row = await db.prepare('SELECT * FROM dev_jobs WHERE id=?').bind(id).first();
  if (!row) return null;
  return { ...row, rawResult: row.result_json, rawContext: row.optional_context, result_json: JSON.parse(row.result_json || '{}'),
    optional_context: row.optional_context ? JSON.parse(row.optional_context) : null };
}

export function missionFromTask(task, jobId) {
  return { id: jobId, goal: task.goal, files: task.files, contextPaths: task.files,
    successCriteria: task.acceptance,
    outputFooter: auditEditContract(task.roadmapId)?.outputFooter,
    outputInstruction: auditEditContract(task.roadmapId) ? `${auditEditContract(task.roadmapId).instruction} Retourne uniquement la ligne corrigée.` : undefined };
}

async function ownerStopped(db, checkAuthority) {
  try {
    const control = await getAutonomyControl(db);
    if (!control || control.paused === true || control.owner_stopped === true || isLegacyOwnerMaxStop(control) ||
        control.repair || control.repair_invalid || control.max_autonomy !== true ||
        (await readMaintenanceFence(db)).paused === true) return true;
    return typeof checkAuthority === 'function' && await checkAuthority() !== true;
  } catch { return true; }
}

export async function driveMax3Mission(env, jobInput, task, { workerSha, fetchImpl = fetch, consult = null,
  readFile = null, maxAttempts = 4, runCoder = null, runGit = null, checkAuthority = null } = {}) {
  const executeCoder = runCoder || (async (...args) => (await import('./coder.js')).runMax3Coder(...args));
  const executeGit = runGit || (async (...args) => (await import('./git-runner.js')).runMax3Git(...args));
  const db = env.DB;
  let job = await loadJob(db, jobInput.id);
  if (!job || job.status !== 'MAX3_ASSIGNED') return { status: 'MAX3_DRIVER_JOB_REQUIRED', advanced: false };
  const assignment = job.result_json.max3_assignment;
  const originalGoal = job.goal, originalContext = job.rawContext;
  const refresh = async () => { job = await loadJob(db, job.id); };
  // The asynchronous owner check is useful for stopping external operations,
  // but it cannot authorize a later D1 write: revocation may race the UPDATE.
  // Match the exact observed result and original assignment in the same SQL.
  const writeRefused = () => Object.assign(new Error('MAX3_CHECKPOINT_WRITE_REFUSED'), { code:'MAX3_CHECKPOINT_WRITE_REFUSED' });
  const writeFence = ` AND created_at=? AND requested_by='mel-autonomy' AND result_json=? AND goal=? AND optional_context IS ?
    AND EXISTS (SELECT 1 FROM max3_authorizations a
      JOIN permission_device_bindings b ON b.owner_id=a.owner_id AND b.device_id=a.device_id
      JOIN computer_devices d ON d.id=b.device_id AND d.token_hash=b.token_hash
      JOIN json_each(a.scope_json) s
      WHERE a.owner_id=? AND a.authorization_id=? AND a.device_id=? AND a.status='ACTIVE'
        AND a.repository=? AND a.base_ref=? AND s.key=? AND s.value=?
        AND b.revoked_at IS NULL AND d.halted=0)
    AND EXISTS (SELECT 1 FROM dev_bridge_state c WHERE c.bridge_id='mel-autonomy-control'
      AND c.status='MAX_AUTONOMY' AND json_valid(c.metadata_json)
      AND COALESCE(json_extract(c.metadata_json,'$.paused'),0)=0
      AND COALESCE(json_extract(c.metadata_json,'$.owner_stopped'),0)=0
      AND json_extract(c.metadata_json,'$.max_autonomy')=1
      AND json_extract(c.metadata_json,'$.owner_control_version')=?
      AND json_extract(c.metadata_json,'$.launch_approved_sha')=?
      AND json_extract(c.metadata_json,'$.repair') IS NULL
      AND COALESCE(json_extract(c.metadata_json,'$.repair_invalid'),0)=0)
    AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND upper(status)='PAUSED')`;
  const writeBindings = () => {
    if (!assignment || !job || assignment.job_created_at !== job.created_at ||
        JSON.stringify(job.result_json.max3_assignment) !== JSON.stringify(assignment) ||
        JSON.stringify(assignment.task) !== JSON.stringify(task) ||
        ![assignment.owner,assignment.authorization_id,assignment.device_id,assignment.repository,
          assignment.base_ref,task.roadmapId,task.contractRevision].every(v=>typeof v==='string' && v.length) ||
        !Number.isSafeInteger(assignment.owner_control_version) || !/^[a-f0-9]{40}$/.test(workerSha || ''))
      throw writeRefused();
    return [job.created_at,job.rawResult,originalGoal,originalContext,assignment.owner,assignment.authorization_id,assignment.device_id,
      assignment.repository,assignment.base_ref,task.roadmapId,task.contractRevision,
      assignment.owner_control_version,workerSha,MAINTENANCE_FENCE_ID];
  };
  const stored = () => job.result_json.max3_checkpoint || null;
  let committed = null, blocked = null, contextBaseSha = null;

  const read = readFile || (async paths => {
    const assignment = job.result_json.max3_assignment;
    const assertReadAuthority = async () => {
      if (await ownerStopped(db, checkAuthority))
        throw Object.assign(new Error('MAX3_CONTEXT_AUTHORITY_REVOKED'), { code: 'MAX3_CONTEXT_AUTHORITY_REVOKED' });
    };
    // Guard the transport, not just reader.read(): its fallback can initiate
    // another HTTP request after a failed API call. Recheck after each response
    // before consuming it. An already in-flight request cannot be recalled.
    const fencedFetch = async (...args) => {
      await assertReadAuthority();
      const response = await fetchImpl(...args);
      try { await assertReadAuthority(); }
      catch (error) {
        try { await response?.body?.cancel(); } catch { /* discard the response */ }
        throw error;
      }
      return response;
    };
    const options = { repository: assignment.repository, branch: assignment.base_ref,
      token: String(env.MEL_GITHUB_TOKEN || ''), fetchImpl: fencedFetch };
    const head = await createGitHubCodeReader(options).head();
    if (!head.remote_verified || !/^[a-f0-9]{40}$/.test(head.sha || '')) throw Object.assign(new Error('MAX3_CONTEXT_SOURCE_UNVERIFIED'), { code: 'MAX3_CONTEXT_SOURCE_UNVERIFIED' });
    contextBaseSha = head.sha;
    const reader = createGitHubCodeReader({ ...options, pinnedSha: contextBaseSha });
    // Do not pre-launch all file requests: authority may change while the
    // first response is in flight. No later file should be read in that case.
    const files = [];
    for (const path of paths) {
      const content = (await reader.read(path)).content;
      const contract=auditEditContract(task.roadmapId);
      const focus = path===contract?.path ? content.split('\n').findIndex(line => line.includes(contract.before)) : -1;
      files.push({ path, content, ...(focus >= 0 ? { focusLine: focus + 1 } : {}) });
    }
    await assertReadAuthority();
    return files;
  });

  const saveCheckpoint = async checkpoint => {
    const next = JSON.stringify(checkpoint);
    if (JSON.stringify(stored()) === next) return;
    const result = await db.prepare(`UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_checkpoint',json(?)),updated_at=?
      WHERE id=? AND status='MAX3_ASSIGNED' AND updated_at=?${writeFence}`)
      .bind(next, Math.max(Date.now(), Number(job.updated_at) + 1), job.id, job.updated_at, ...writeBindings()).run();
    if (Number(result?.meta?.changes) !== 1) throw writeRefused();
    await refresh();
  };

  // A failed attempt archives its receipts so the next attempt can dispatch fresh commands.
  const archiveAttempt = async checkpoint => {
    const { max3_coder, max3_coder_result, ...rest } = job.result_json;
    if (rest.max3_git || rest.max3_git_result || rest.max3_report)
      throw Object.assign(new Error('MAX3_GIT_RECONCILIATION_REQUIRED'), { code: 'MAX3_GIT_RECONCILIATION_REQUIRED' });
    if (!max3_coder && !max3_coder_result) return saveCheckpoint(checkpoint);
    const archive = [...(rest.max3_attempt_archive || []), { max3_coder, max3_coder_result }];
    const next = JSON.stringify({ ...rest, max3_checkpoint: checkpoint, max3_attempt_archive: archive });
    const result = await db.prepare(`UPDATE dev_jobs SET result_json=?,updated_at=?
      WHERE id=? AND status='MAX3_ASSIGNED' AND updated_at=?${writeFence}`)
      .bind(next, Math.max(Date.now(), Number(job.updated_at) + 1), job.id, job.updated_at, ...writeBindings()).run();
    if (Number(result?.meta?.changes) !== 1) throw writeRefused();
    await refresh();
  };

  const classify = result => PENDING.has(result.status) ? { pending: true, status: result.status }
    : RETRYABLE.has(result.status) ? { failure: `${result.status} ${result.code || ''}`.trim() }
    : { blocked: true, status: result.status };

  const deps = {
    readFiles: read,
    ownerStopped: () => ownerStopped(db, checkAuthority),
    // Repair/consult events are persisted in the fenced checkpoint.
    // The orchestrator's optional observer is not a second journal.
    saveCheckpoint,
    consult: typeof consult === 'function' ? consult : undefined,
    generate: async ({ content }) => {
      const result = await executeCoder(env, job, task, { workerSha, fetchImpl, promptOverride: content, contextBaseSha });
      await refresh();
      if (result.status !== 'MAX3_CODER_ANSWERED') return classify(result);
      return result.response;
    },
    resumeGenerate: async () => {
      // Do not infer a submission from a checkpoint alone; only a persistent
      // receipt permits observation without the original source read.
      if (!job.result_json?.max3_coder) return null;
      const result = await executeCoder(env, job, task, { workerSha, fetchImpl, observeOnly: true });
      await refresh();
      return { reserved: true, result: result.status === 'MAX3_CODER_ANSWERED' ? result.response : classify(result) };
    },
    // The scoped edit, its tests and the commit are one authority-fenced Companion command.
    apply: async () => {
      // The runner applies/tests/commits as one fenced command. At this
      // stage only the persisted coder proposal can identify its target;
      // the task's requested files are not evidence of an actual edit.
      const coder = job.result_json.max3_coder;
      const result = job.result_json.max3_coder_result;
      if (typeof coder?.command_id !== 'string' || !coder.command_id || result?.command_id !== coder.command_id ||
          !result.proposal || typeof result.proposal.path !== 'string' || !result.proposal.path.trim())
        return { blocked: true, status: 'MAX3_CODER_PROPOSAL_RECEIPT_REQUIRED' };
      return { changedPaths: [result.proposal.path] };
    },
    runTests: async () => {
      const result = await executeGit(env, job, { workerSha, fetchImpl });
      await refresh();
      if (result.status === 'MAX3_GIT_COMMITTED') {
        committed = { sha: result.commit_sha, paths: [result.path], result_ref: result.result_ref };
        return { ok: true, output: '' };
      }
      const mapped = classify(result);
      if (mapped.failure) return { ok: false, output: mapped.failure };
      return mapped;
    },
    revert: archiveAttempt,
    commit: async () => committed,
  };

  // ownerStopped is evaluated before every attempt; tests ran inside the fenced command.
  let outcome;
  try {
    outcome = await runMax3Mission({ mission: missionFromTask(task, job.id), deps,
      checkpoint: stored(), maxAttempts });
  } catch (error) {
    if (error?.code === 'MAX3_CHECKPOINT_WRITE_REFUSED') return { status:error.code, advanced:false };
    throw error;
  }
  await refresh();
  if (outcome.outcome === 'COMMITTED') {
    if (await ownerStopped(db, checkAuthority)) return { status: 'MAX3_STOPPED', advanced: false };
    const existing = job.result_json.max3_mission_report;
    if (existing && JSON.stringify(existing) !== JSON.stringify(outcome.report))
      return { status: 'MAX3_REPORT_CONFLICT', advanced: false };
    let reportBindings;
    try { reportBindings = writeBindings(); } catch { return {status:'MAX3_CHECKPOINT_WRITE_REFUSED',advanced:false}; }
    const saved = existing ? null : await db.prepare(`UPDATE dev_jobs SET result_json=json_set(result_json,'$.max3_mission_report',json(?)),updated_at=?
      WHERE id=? AND status='MAX3_ASSIGNED' AND updated_at=?${writeFence}`)
      .bind(JSON.stringify(outcome.report), Math.max(Date.now(), Number(job.updated_at) + 1), job.id, job.updated_at, ...reportBindings).run();
    if (!existing && Number(saved?.meta?.changes) !== 1)
      return { status: 'MAX3_CHECKPOINT_WRITE_REFUSED', advanced: false };
    return { status: 'MAX3_GIT_COMMITTED', advanced: false, commit_sha: committed?.sha || outcome.report.commit?.sha,
      report: outcome.report, ci_verified: false, outcome: outcome.outcome };
  }
  blocked = outcome.waitingOn;
  return { status: `MAX3_${outcome.outcome}`, advanced: false, waiting_on: blocked, report: outcome.report, outcome: outcome.outcome };
}
