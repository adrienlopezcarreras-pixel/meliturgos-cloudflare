import { readFile, writeFile, appendFile } from 'node:fs/promises';

const SHA40 = /^[0-9a-f]{40}$/i;
const tick = JSON.parse(await readFile('gen2-42-autonomy-tick.raw.json', 'utf8'));
const pendingPayload = JSON.parse(await readFile('gen2-42-teacher-pending.raw.json', 'utf8'));
const tickValue = tick && typeof tick.tick === 'object' && tick.tick ? tick.tick : tick;

if (!tickValue || typeof tickValue !== 'object' || Array.isArray(tickValue)) throw new Error('AUTONOMY_TICK_INVALID_RESPONSE');
if (tickValue.ok === false) throw new Error('AUTONOMY_TICK_FAILED:' + String(tickValue.error || tickValue.runtime_error || tickValue.status || 'UNKNOWN'));

const pending = pendingPayload && Array.isArray(pendingPayload.pending) ? pendingPayload.pending : null;
if (!pending) throw new Error('TEACHER_PENDING_INVALID_RESPONSE');

const canonical = pending.flatMap((row) => {
  if (!row || typeof row !== 'object') return [];
  const candidate = row.candidate && typeof row.candidate === 'object' ? row.candidate : {};
  const branch = String(candidate.branch || '');
  const sha = String(row.target_sha || candidate.sha || '');
  if (branch !== 'candidate/mel-clean-autonomy' || !SHA40.test(sha)) return [];
  return [{
    request_id: row.request_id || null,
    job_id: row.job_id || null,
    target_sha: sha,
    candidate_branch: branch,
    stage: row.stage || null,
    roadmap_id: row.provenance && typeof row.provenance === 'object' ? (row.provenance.roadmap_id || null) : null,
  }];
});
// A failed proof must still leave a bounded, sanitized diagnostic artifact.
// Never include arbitrary error strings, job identifiers, or payloads here.
if (!canonical.length) {
  const knownCodes = new Set([
    'MAX2_PRETEACHER_WORKER_SHA_REQUIRED','MAX2_PRETEACHER_CANONICAL_REPOSITORY_REQUIRED',
    'MAX2_PRETEACHER_RUNTIME_VERIFICATION_REQUIRED','MAX2_PRETEACHER_RECEIPT_RECOVERY_REQUIRED',
    'MAX2_PRETEACHER_INTERNAL_MISSION_REQUIRED','MAX2_PRETEACHER_MISSION_STATE_REQUIRED',
    'MAX2_PRETEACHER_JOB_REVISION_REQUIRED','MAX2_PRETEACHER_LEASE_OWNER_REQUIRED',
    'MAX2_PRETEACHER_OWNER_AUTHORITY_REQUIRED','MAX2_PRETEACHER_LEASE_REQUIRED',
    'MAX2_PRETEACHER_JOB_CHANGED','MAX2_PRETEACHER_OWNER_AUTHORITY_CHANGED',
    'MAX2_PRETEACHER_AUTHORITY_UNAVAILABLE','MAX2_PRETEACHER_DISABLED',
    'MAX2_TEACHER_TRANSPORT_TOKEN_REQUIRED','MAX2_OWNER_CUTOVER_REQUIRED',
    'MAX2_RUNTIME_VERIFICATION_ONLY','ROADMAP_PRIORITY_ABSOLUTE',
    'ROADMAP_PREREQUISITES_PENDING','AUTONOMY_SINGLE_FLIGHT_BUSY',
    'AUTONOMY_FOCUS_NOT_SLOT_OWNER','PC_CPU_BUSY','PC_RAM_INSUFFICIENT'
  ]);
  const knownStages = new Set(['QUEUED','PLANNING','COUNCIL_COMPLETE','WAITING_TEACHER',
    'TEACHER_APPROVED','WAITING_DEPENDENCY','FAILED','COMPLETED','READY_FOR_REVIEW']);
  const safe = (value, allowed) => typeof value === 'string' && allowed.has(value) ? value : null;
  const diagnostic = {
    schema: 'mel.gen2-42-teacher-rebase/v1',
    workflow_sha: SHA40.test(process.env.GITHUB_SHA || '') ? process.env.GITHUB_SHA : null,
    status: 'FAILED',
    failure_code: 'NO_CANONICAL_TEACHER_HANDOFF_AFTER_TICK',
    canonical_pending_count: 0,
    pending_total: pending.length,
    tick: {
      advanced: tickValue.advanced === true,
      job_status: safe(tickValue.job?.status, knownStages),
      block_reason: safe(tickValue.progress?.block_reason, knownCodes),
      max2_code: safe(tickValue.max2?.code, knownCodes),
      verification_code: safe(tickValue.runtime_recertification?.code, knownCodes),
      external_wait_code: safe(tickValue.ensured?.external_progress?.status, knownCodes)
    },
    constraints: {preview_only:true, production_deploy_allowed:false, goal_content_exposed:false, council_content_exposed:false}
  };
  await writeFile('gen2-42-teacher-rebase.json', JSON.stringify(diagnostic, null, 2) + '\n', 'utf8');
  console.error(JSON.stringify(diagnostic));
  throw new Error(diagnostic.failure_code);
}

const reconciliation = tickValue.reconciliation && typeof tickValue.reconciliation === 'object' ? tickValue.reconciliation : {};
const job = tickValue.job && typeof tickValue.job === 'object' ? tickValue.job : {};
const teacher = tickValue.teacher && typeof tickValue.teacher === 'object' ? tickValue.teacher : {};

const proof = {
  schema: 'mel.gen2-42-teacher-rebase/v1',
  workflow_sha: process.env.GITHUB_SHA || null,
  tick: {
    status: tickValue.status || null,
    ok: tickValue.ok !== false,
    job: { id: job.id || null, status: job.status || null, roadmap_id: job.roadmap_id || null },
    teacher: { status: teacher.status || null, request_id: teacher.request_id || null },
    reconciliation: {
      stale: (Array.isArray(reconciliation.stale) ? reconciliation.stale : []).slice(0, 20).map((row) => ({
        request_id: row?.request_id || null,
        job_id: row?.job_id || null,
        previous_target_sha: row?.previous_target_sha || null,
        current_candidate_sha: row?.current_candidate_sha || null,
      })),
      applied: (Array.isArray(reconciliation.applied) ? reconciliation.applied : []).slice(0, 20).map((row) => ({
        request_id: row?.request_id || null,
        job_id: row?.job_id || null,
        status: row?.status || null,
        verdict: row?.verdict || null,
        target_sha: row?.target_sha || null,
      })),
    },
  },
  canonical_pending_count: canonical.length,
  pending: canonical.slice(0, 20),
  constraints: {
    preview_only: true,
    candidate_only: true,
    production_deploy_allowed: false,
    goal_content_exposed: false,
    council_content_exposed: false,
  },
};

await writeFile('gen2-42-teacher-rebase.json', JSON.stringify(proof, null, 2) + '\n', 'utf8');
if (process.env.GITHUB_STEP_SUMMARY) {
  const lines = [
    '### GEN2-42 canonical Teacher rebase',
    '',
    '- Tick status: ' + String(proof.tick.status),
    '- Canonical pending Teacher requests: ' + String(canonical.length),
    ...canonical.slice(0, 5).map((row) => '- ' + row.request_id + ' · ' + row.target_sha + ' · ' + row.stage),
    '',
  ];
  await appendFile(process.env.GITHUB_STEP_SUMMARY, lines.join('\n'), 'utf8');
}
console.log(JSON.stringify({ tick_status: proof.tick.status, canonical_pending_count: canonical.length, pending: canonical.slice(0, 5) }, null, 2));
