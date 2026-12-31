import { getAutonomyControl, isLegacyOwnerMaxStop, autonomyControlCasValues } from '../evolution/autonomy-control.js';
import { ROTATABLE_PROVIDER_EXHAUSTION_SQL, PASSIVE_QUEUED_AUTONOMY_SQL } from '../evolution/provider-exhaustion-rotation.js';
import { MAINTENANCE_FENCE_ID, readMaintenanceFence } from '../maintenance/maintenance-gate.js';
import { permissionBrokerDeviceAllowed } from '../core/security.js';
import { flattenRoadmap, isClosedRoadmapStatus } from '../roadmap/master-roadmap.js';
import { AutonomySupervisor, currentRoadmap } from '../evolution/autonomy-supervisor.js';
import { tryAcquireAutonomyRuntimeLease, releaseAutonomyRuntimeLease } from '../evolution/autonomy-runtime-lease.js';
import { prepareRoadmapTask } from './roadmap-task.js';
import { Max3MissionJournal, prepareMax3Mission } from './mission-journal.js';

import { cloudEnabled, cloudReady } from './cloud.js';
const MAX3_MAX_ATTEMPTS = 4;
const fail = code => { throw Object.assign(new Error(code), { code }); };
const activeControl = control => control && !control.paused && !control.owner_stopped &&
  !isLegacyOwnerMaxStop(control) && control.max_autonomy === true &&
  !control.repair && !control.repair_invalid &&
  Number.isSafeInteger(control.owner_control_version) && control.owner_control_version > 0;
const enabled = env => env?.MEL_AUTONOMY_ENGINE === 'MAX3_ONLY' && env?.MAX3_ASSIGNMENT_ENABLED === 'true';
const configuredRepository = env => String(env?.MEL_GITHUB_REPOSITORY || '');
const configuredBase = env => String(env?.MEL_GITHUB_BRANCH || 'candidate/mel-clean-autonomy');
const deviceAllowed = (env, owner, deviceId) =>
  owner === String(env?.MEL_PERMISSION_OWNER_ID || env?.MELITURGOS_USER || '') &&
  permissionBrokerDeviceAllowed(env, { owner, actor: String(env?.MELITURGOS_USER || '') }, deviceId);

const journalSteps = [
  { to: 'VALIDATING', reason: 'MEL assignment received' },
  { to: 'PLANNING', reason: 'Authorized roadmap contract validated' },
  { to: 'READING_CONTEXT', reason: 'Mission context supplied to the coder' },
  { to: 'CODING', reason: 'Companion coder result verified', evidence: 'coder' },
  { to: 'APPLYING', reason: 'Companion reported the scoped edit' },
  { to: 'TESTING', reason: 'Companion reported the scoped tests' },
  { to: 'COMMITTING', reason: 'Companion commit receipt verified', evidence: 'git' },
];

function missionContract(job, task, authorization) {
  const authority = JSON.stringify({ owner: authorization.owner_id, authorization_id: authorization.authorization_id,
    device_id: authorization.device_id, job_created_at: job.created_at, contract_revision: task.contractRevision });
  return { authority, goal: task.goal, repository: authorization.repository, branch: authorization.base_ref,
    paths: task.files, successCriteria: task.acceptance };
}

function assignmentFor(job, task, authorization, control) {
  return { authorization_id: authorization.authorization_id, owner: authorization.owner_id,
    device_id: authorization.device_id, repository: authorization.repository, base_ref: authorization.base_ref,
    job_created_at: job.created_at, owner_control_version: control.owner_control_version, task };
}

async function syncMissionJournal(db, job, task, authorization, control, target, receipts = {}) {
  const journal = new Max3MissionJournal(db, { runtimeFence: {
    controlSnapshot: autonomyControlCasValues(control, {exact:true}), maintenanceFenceId: MAINTENANCE_FENCE_ID,
    authorization, jobId: job.id, jobCreatedAt: job.created_at,
    assignment: job.result_json?.max3_assignment || assignmentFor(job, task, authorization, control)
  } });
  await journal.initialize();
  const expected = missionContract(job, task, authorization);
  let mission = await journal.get(job.id);
  if (!mission) fail('MAX3_JOURNAL_MISSING');
  if (Object.entries(expected).some(([key, value]) => JSON.stringify(mission[key]) !== JSON.stringify(value)))
    fail('MAX3_JOURNAL_ASSIGNMENT_MISMATCH');
  const targetIndex = journalSteps.findIndex(step => step.to === target);
  if (targetIndex < 0) fail('MAX3_JOURNAL_TARGET_INVALID');
  const commandEvidence = {
    ...(job.result_json?.max3_coder?.command_id ? { coder: `command:${job.result_json.max3_coder.command_id}` } : {}),
    ...(job.result_json?.max3_git?.command_id ? { git: `command:${job.result_json.max3_git.command_id}` } : {}),
    ...receipts,
  };
  for (let attempt = 0; attempt < 12; attempt++) {
    const index = mission.state === 'RECEIVED' ? -1 : journalSteps.findIndex(step => step.to === mission.state);
    if ((index === -1 && mission.state !== 'RECEIVED') || mission.version !== index + 1 ||
        mission.history.length !== mission.version ||
        Object.entries(expected).some(([key, value]) => JSON.stringify(mission[key]) !== JSON.stringify(value)))
      fail('MAX3_JOURNAL_RECONCILIATION_REQUIRED');
    const recordedEvidence = [];
    for (let i = 0; i <= index; i++) {
      const step = journalSteps[i], event = mission.history[i];
      if (!event || event.id !== `runtime-${step.to.toLowerCase()}` ||
          event.from !== (i === 0 ? 'RECEIVED' : journalSteps[i - 1].to) ||
          event.to !== step.to || event.version !== i + 1 || event.reason !== step.reason ||
          event.result !== null || (step.evidence
            ? !/^command:[0-9a-f-]{36}$/.test(event.evidence || '') ||
              commandEvidence[step.evidence] !== event.evidence
            : event.evidence !== null))
        fail('MAX3_JOURNAL_RECONCILIATION_REQUIRED');
      if (event.evidence) recordedEvidence.push(event.evidence);
    }
    if (JSON.stringify(mission.evidence) !== JSON.stringify(recordedEvidence))
      fail('MAX3_JOURNAL_RECONCILIATION_REQUIRED');
    if (index >= targetIndex) {
      await journal.assertRuntimeAuthority();
      return mission;
    }
    const step = journalSteps[index + 1];
    const evidence = step.evidence ? commandEvidence[step.evidence] : null;
    if (step.evidence && !evidence) fail('MAX3_JOURNAL_EVIDENCE_REQUIRED');
    try {
      ({ mission } = await journal.transition({ id: job.id, expectedVersion: mission.version,
        eventId: `runtime-${step.to.toLowerCase()}`, to: step.to, reason: step.reason, evidence }));
    } catch (error) {
      if (error?.code !== 'MAX3_VERSION_CONFLICT') throw error;
      mission = await journal.get(job.id);
      if (!mission) fail('MAX3_JOURNAL_RECONCILIATION_REQUIRED');
    }
  }
  fail('MAX3_JOURNAL_CONCURRENT_UPDATE');
}

export async function ensureMax3AuthorizationTable(db) {
  await db.prepare(`CREATE TABLE IF NOT EXISTS max3_authorizations (
    owner_id TEXT PRIMARY KEY, authorization_id TEXT NOT NULL, device_id TEXT NOT NULL,
    repository TEXT NOT NULL, base_ref TEXT NOT NULL, scope_json TEXT NOT NULL,
    status TEXT NOT NULL, updated_at INTEGER NOT NULL
  )`).run();
}

async function boundDevice(db, owner, deviceId) {
  return db.prepare(`SELECT 1 AS allowed FROM permission_device_bindings b
    JOIN computer_devices d ON d.id=b.device_id AND d.token_hash=b.token_hash
    WHERE b.owner_id=? AND b.device_id=? AND b.revoked_at IS NULL AND d.halted=0`)
    .bind(owner, deviceId).first();
}

// Only the primary-owner Broker route may call these functions.
export async function setMax3Authorization({ env, owner, actor, deviceId, repository, baseRef, roadmapIds }) {
  if (!enabled(env)) fail('MAX3_ASSIGNMENT_DISABLED');
  if (!deviceAllowed(env, owner, deviceId) || !await boundDevice(env.DB, owner, deviceId))
    fail('MAX3_DEVICE_NOT_BOUND');
  if (typeof repository !== 'string' || !/^[A-Za-z0-9._-]+\/[A-Za-z0-9._-]+$/.test(repository) ||
      repository !== configuredRepository(env) || typeof baseRef !== 'string' ||
      !/^[A-Za-z0-9][A-Za-z0-9._/-]{0,199}$/.test(baseRef) ||
      baseRef.includes('..') || baseRef.includes('//') || baseRef.endsWith('/') ||
      baseRef.endsWith('.') || baseRef.split('/').some(part => part.endsWith('.lock')) ||
      baseRef !== configuredBase(env)) fail('MAX3_REPOSITORY_SCOPE_INVALID');
  if (!Array.isArray(roadmapIds) || !roadmapIds.length || roadmapIds.length > 100 ||
      new Set(roadmapIds).size !== roadmapIds.length ||
      roadmapIds.some(id => typeof id !== 'string' || !/^[A-Z0-9][A-Z0-9-]{0,79}$/.test(id)))
    fail('MAX3_SCOPE_INVALID');
  const roadmap = flattenRoadmap();
  const scope = {};
  for (const id of [...roadmapIds].sort()) {
    const item = roadmap.find(row => row.id === id);
    if (!item || isClosedRoadmapStatus(item.status) ||
        ['BLOCKED_HUMAN', 'BLOCKED_EXTERNAL'].includes(item.status) ||
        item.mode !== 'IMPLEMENT' || item.proof_recipe_only ||
        !item.contract_revision || !item.code_paths?.length || !item.test_paths?.length || !item.acceptance?.length)
      fail('MAX3_SCOPE_INVALID');
    scope[id] = item.contract_revision;
  }
  await ensureMax3AuthorizationTable(env.DB);
  const authorizationId = crypto.randomUUID();
  const now = Date.now();
  const [write] = await env.DB.batch([
    env.DB.prepare(`INSERT INTO max3_authorizations(owner_id,authorization_id,device_id,repository,base_ref,scope_json,status,updated_at)
      SELECT ?,?,?,?,?,?,'ACTIVE',? WHERE EXISTS (
        SELECT 1 FROM permission_device_bindings b JOIN computer_devices d
        ON d.id=b.device_id AND d.token_hash=b.token_hash
        WHERE b.owner_id=? AND b.device_id=? AND b.revoked_at IS NULL AND d.halted=0)
      ON CONFLICT(owner_id) DO UPDATE SET authorization_id=excluded.authorization_id,
        device_id=excluded.device_id,repository=excluded.repository,base_ref=excluded.base_ref,
        scope_json=excluded.scope_json,status='ACTIVE',updated_at=excluded.updated_at
      WHERE max3_authorizations.status<>'ACTIVE' OR max3_authorizations.device_id<>excluded.device_id
        OR max3_authorizations.repository<>excluded.repository OR max3_authorizations.base_ref<>excluded.base_ref
        OR max3_authorizations.scope_json<>excluded.scope_json`)
      .bind(owner, authorizationId, deviceId, repository, baseRef, JSON.stringify(scope), now, owner, deviceId),
    env.DB.prepare(`INSERT INTO permission_audit(event_id,owner_id,actor_id,grant_id,action,event_at,details_json)
      SELECT ?,?,?,NULL,'MAX3_AUTHORIZED',?,? WHERE changes()=1`)
      .bind(crypto.randomUUID(), owner, actor, now,
        JSON.stringify({ authorization_id: authorizationId, device_id: deviceId, repository, base_ref: baseRef, scope })),
  ]);
  const saved = await readAuthorization(env);
  if (!saved) fail('MAX3_DEVICE_NOT_BOUND');
  if (saved.device_id !== deviceId || saved.repository !== repository || saved.base_ref !== baseRef ||
      saved.scope_json !== JSON.stringify(scope))
    fail('MAX3_AUTHORIZATION_CONFLICT');
  return { authorization_id: saved.authorization_id, device_id: deviceId, repository, base_ref: baseRef, scope,
    replayed: Number(write?.meta?.changes) === 0 };
}

export async function revokeMax3Authorization({ env, owner, actor }) {
  await ensureMax3AuthorizationTable(env.DB);
  const now = Date.now();
  const [write] = await env.DB.batch([
    env.DB.prepare("UPDATE max3_authorizations SET status='REVOKED',updated_at=? WHERE owner_id=? AND status='ACTIVE'")
      .bind(now, owner),
    env.DB.prepare(`INSERT INTO permission_audit(event_id,owner_id,actor_id,grant_id,action,event_at,details_json)
      SELECT ?,?,?,NULL,'MAX3_AUTHORIZATION_REVOKED',?,'{}' WHERE changes()=1`)
      .bind(crypto.randomUUID(), owner, actor, now),
  ]);
  return { revoked: true, changed: Number(write?.meta?.changes) === 1 };
}

async function readAuthorization(env) {
  await ensureMax3AuthorizationTable(env.DB);
  const owner = String(env?.MEL_PERMISSION_OWNER_ID || env?.MELITURGOS_USER || '');
  const authorization = await env.DB.prepare("SELECT * FROM max3_authorizations WHERE owner_id=? AND status='ACTIVE'")
    .bind(owner).first();
  if (!authorization || authorization.repository !== configuredRepository(env) ||
      authorization.base_ref !== configuredBase(env) || !deviceAllowed(env, owner, authorization.device_id) ||
      !await boundDevice(env.DB, owner, authorization.device_id)) return null;
  try { authorization.scope = JSON.parse(authorization.scope_json); }
  catch { return null; }
  if (!authorization.scope || typeof authorization.scope !== 'object' || Array.isArray(authorization.scope)) return null;
  return authorization;
}

async function assignMax3Mission(env, job, task, authorization, control, lease) {
  const assignment = assignmentFor(job, task, authorization, control);
  const raw = await env.DB.prepare('SELECT optional_context FROM dev_jobs WHERE id=?').bind(job.id).first();
  if (!raw || JSON.stringify(JSON.parse(raw.optional_context)) !== JSON.stringify(job.optional_context))
    fail('MAX3_ASSIGNMENT_CONFLICT');
  const now = Date.now();
  await new Max3MissionJournal(env.DB).initialize();
  const mission = prepareMax3Mission({ id: job.id, ...missionContract(job, task, authorization), maxAttempts: MAX3_MAX_ATTEMPTS, at: now });
  const missionJson = JSON.stringify(mission);
  const assignmentJson = JSON.stringify(assignment);
  const updatedAt = Math.max(now, Number(job.updated_at) + 1);
  const auditId = crypto.randomUUID();
  const update = env.DB.prepare(`UPDATE dev_jobs
    SET status='MAX3_ASSIGNED', result_json=json_object('max3_assignment',json(?)), updated_at=?
    WHERE id=? AND created_at=? AND updated_at=? AND requested_by='mel-autonomy' AND status='QUEUED'
      AND goal=? AND optional_context=? AND result_json IS NULL AND plan_json IS NULL
      AND patch_json IS NULL AND candidate_branch IS NULL
      AND COALESCE(files_json,'[]')='[]' AND COALESCE(tests_json,'[]')='[]'
      AND EXISTS (SELECT 1 FROM max3_authorizations a
        JOIN permission_device_bindings b ON b.owner_id=a.owner_id AND b.device_id=a.device_id
        JOIN computer_devices d ON d.id=b.device_id AND d.token_hash=b.token_hash
        JOIN json_each(a.scope_json) s
        WHERE a.owner_id=? AND a.authorization_id=? AND a.device_id=? AND a.status='ACTIVE'
          AND a.repository=? AND a.base_ref=? AND a.scope_json=?
          AND s.key=? AND s.value=? AND b.revoked_at IS NULL AND d.halted=0)
      AND EXISTS (SELECT 1 FROM dev_bridge_state c WHERE c.bridge_id='mel-autonomy-control'
        AND c.status='MAX_AUTONOMY' AND json_valid(c.metadata_json)
        AND COALESCE(json_extract(c.metadata_json,'$.paused'),0)=0
        AND COALESCE(json_extract(c.metadata_json,'$.owner_stopped'),0)=0
        AND json_extract(c.metadata_json,'$.max_autonomy')=1
        AND json_extract(c.metadata_json,'$.owner_control_version')=?
        AND json_extract(c.metadata_json,'$.repair') IS NULL)
      AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND upper(status)='PAUSED')
      AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id='runtime-lease:autonomy-heartbeat'
        AND status=? AND last_seen>?)
      AND NOT EXISTS (SELECT 1 FROM dev_jobs WHERE id<>? AND requested_by='mel-autonomy'
        AND status NOT IN ('CANCELLED','FAILED','COMPLETED','DONE','DONE_VERIFIED','VERIFIED','ACCEPTED','WAITING_DEPENDENCY')
        AND NOT COALESCE(${ROTATABLE_PROVIDER_EXHAUSTION_SQL},0)
        AND NOT COALESCE(${PASSIVE_QUEUED_AUTONOMY_SQL},0))`)
    .bind(assignmentJson, updatedAt,
      job.id, job.created_at, job.updated_at, job.goal, raw.optional_context,
      authorization.owner_id, authorization.authorization_id, authorization.device_id,
      authorization.repository, authorization.base_ref, authorization.scope_json,
      task.roadmapId, task.contractRevision, control.owner_control_version, MAINTENANCE_FENCE_ID,
      `LEASED:${lease.owner}`, now, job.id);
  const audit = env.DB.prepare(`INSERT INTO permission_audit
    (event_id,owner_id,actor_id,grant_id,action,event_at,details_json)
    SELECT ?,?,?,NULL,'MAX3_JOB_ASSIGNED',?,? WHERE changes()=1`)
    .bind(auditId, authorization.owner_id, 'mel-core', now,
      JSON.stringify({ job_id: job.id, job_created_at: job.created_at, authorization_id: authorization.authorization_id,
        device_id: authorization.device_id, roadmap_id: task.roadmapId, contract_revision: task.contractRevision }));
  const journalInsert = env.DB.prepare(`INSERT INTO max3_missions(id,version,document)
    SELECT ?,0,? WHERE EXISTS (SELECT 1 FROM dev_jobs WHERE id=? AND created_at=? AND updated_at=?
      AND status='MAX3_ASSIGNED' AND result_json=json_object('max3_assignment',json(?)))
      AND EXISTS (SELECT 1 FROM permission_audit WHERE event_id=?)`)
    .bind(job.id, missionJson, job.id, job.created_at, updatedAt, assignmentJson, auditId);
  const invariant = env.DB.prepare(`SELECT CASE WHEN EXISTS (SELECT 1 FROM dev_jobs
      WHERE id=? AND created_at=? AND updated_at=? AND status='MAX3_ASSIGNED'
        AND result_json=json_object('max3_assignment',json(?)))
      AND (NOT EXISTS (SELECT 1 FROM permission_audit WHERE event_id=?)
        OR NOT EXISTS (SELECT 1 FROM max3_missions WHERE id=? AND version=0 AND document=?))
    THEN json('MAX3_JOURNAL_TRANSACTION_FAILED') ELSE 1 END AS verified`)
    .bind(job.id, job.created_at, updatedAt, assignmentJson, auditId, job.id, missionJson);
  const [result] = await env.DB.batch([update, audit, journalInsert, invariant]);
  return Number(result?.meta?.changes) === 1;
}

async function resumeUnstartedAssignment(env, job, authorization, control) {
  if (Object.keys(job.result_json || {}).length !== 1 || job.plan_json !== null ||
      job.patch_json !== null || job.candidate_branch !== null ||
      !Array.isArray(job.files_json) || job.files_json.length ||
      !Array.isArray(job.tests_json) || job.tests_json.length) return false;
  const lease = await tryAcquireAutonomyRuntimeLease({ db: env.DB });
  if (!lease.acquired) return false;
  try {
    const raw = await env.DB.prepare('SELECT result_json,requested_by,goal,optional_context FROM dev_jobs WHERE id=?').bind(job.id).first();
    if (!raw || raw.requested_by !== 'mel-autonomy' || raw.goal !== job.goal ||
        JSON.stringify(JSON.parse(raw.optional_context)) !== JSON.stringify(job.optional_context) ||
        JSON.stringify(JSON.parse(raw.result_json)) !== JSON.stringify(job.result_json)) return false;
    const now = Date.now();
    const update = env.DB.prepare(`UPDATE dev_jobs
      SET result_json=json_set(result_json,'$.max3_assignment.owner_control_version',?),updated_at=?
      WHERE id=? AND created_at=? AND updated_at=? AND status='MAX3_ASSIGNED' AND result_json=?
        AND requested_by='mel-autonomy' AND goal=? AND optional_context=?
        AND plan_json IS NULL AND patch_json IS NULL AND candidate_branch IS NULL
        AND COALESCE(files_json,'[]')='[]' AND COALESCE(tests_json,'[]')='[]'
        AND EXISTS (SELECT 1 FROM max3_authorizations a
          JOIN permission_device_bindings b ON b.owner_id=a.owner_id AND b.device_id=a.device_id
          JOIN computer_devices d ON d.id=b.device_id AND d.token_hash=b.token_hash
          WHERE a.owner_id=? AND a.authorization_id=? AND a.device_id=? AND a.status='ACTIVE'
            AND a.repository=? AND a.base_ref=? AND a.scope_json=?
            AND b.revoked_at IS NULL AND d.halted=0)
        AND EXISTS (SELECT 1 FROM dev_bridge_state c WHERE c.bridge_id='mel-autonomy-control'
          AND c.status='MAX_AUTONOMY' AND json_valid(c.metadata_json)
          AND COALESCE(json_extract(c.metadata_json,'$.paused'),0)=0
          AND COALESCE(json_extract(c.metadata_json,'$.owner_stopped'),0)=0
          AND json_extract(c.metadata_json,'$.max_autonomy')=1
          AND json_extract(c.metadata_json,'$.owner_control_version')=?
          AND json_extract(c.metadata_json,'$.repair') IS NULL)
        AND NOT EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id=? AND upper(status)='PAUSED')
        AND EXISTS (SELECT 1 FROM dev_bridge_state WHERE bridge_id='runtime-lease:autonomy-heartbeat'
          AND status=? AND last_seen>?)`)
      .bind(control.owner_control_version, Math.max(now, Number(job.updated_at) + 1), job.id,
        job.created_at, job.updated_at, raw.result_json, job.goal, raw.optional_context, authorization.owner_id,
        authorization.authorization_id, authorization.device_id, authorization.repository,
        authorization.base_ref, authorization.scope_json, control.owner_control_version,
        MAINTENANCE_FENCE_ID, `LEASED:${lease.owner}`, now);
    const audit = env.DB.prepare(`INSERT INTO permission_audit
      (event_id,owner_id,actor_id,grant_id,action,event_at,details_json)
      SELECT ?,?,'mel-core',NULL,'MAX3_ASSIGNMENT_RESUMED',?,? WHERE changes()=1`)
      .bind(crypto.randomUUID(), authorization.owner_id, now,
        JSON.stringify({ job_id: job.id, authorization_id: authorization.authorization_id }));
    const [result] = await env.DB.batch([update, audit]);
    return Number(result?.meta?.changes) === 1;
  } finally {
    await releaseAutonomyRuntimeLease({ db: env.DB, owner: lease.owner });
  }
}

export async function runMax3RuntimeTick(env, options = {}) {
  try { return await runMax3RuntimeTickInternal(env, options); }
  catch (error) {
    if (error?.code === 'MAX3_JOURNAL_AUTHORITY_REVOKED') return { status: 'MAX3_STOPPED', advanced: false };
    throw error;
  }
}

async function runMax3RuntimeTickInternal(env, { repository, onlyJobId = null, fetchImpl = fetch, driver = null, consult = null } = {}) {
  if (cloudEnabled(env)) {
    const sha = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? MEL_DEPLOYED_GIT_SHA : env.MEL_DEPLOYED_GIT_SHA;
    const ready = env.DB && cloudReady(env,await getAutonomyControl(env.DB),sha) &&
      (await readMaintenanceFence(env.DB)).paused === false;
    return { status:ready?'MAX3_CLOUD_WAITING_FOR_RUNNER':'PAUSED', advanced:false, paused:!ready };
  }
  if (!enabled(env)) return { status: 'MAX3_ASSIGNMENT_DISABLED', advanced: false };
  if (!env.DB || !repository) return { status: 'MAX3_STORAGE_UNAVAILABLE', advanced: false };
  const control = await getAutonomyControl(env.DB);
  if (!activeControl(control) || (await readMaintenanceFence(env.DB)).paused)
    return { status: 'PAUSED', advanced: false };
  const authorization = await readAuthorization(env);
  if (!authorization) return { status: 'MAX3_AUTHORIZATION_REQUIRED', advanced: false };
  const jobs = await repository.listActiveAutonomyJobs();
  const assigned = jobs.filter(job => job.status === 'MAX3_ASSIGNED');
  if (assigned.length > 1) return { status: 'MAX3_ASSIGNMENT_CONFLICT', advanced: false };
  if (assigned.length === 1) {
    const job = assigned[0], assignment = job.result_json?.max3_assignment;
    if (onlyJobId && onlyJobId !== job.id) return { status: 'MAX3_WAITING_ASSIGNMENT', advanced: false };
    if (!assignment || assignment.authorization_id !== authorization.authorization_id ||
        assignment.owner !== authorization.owner_id || assignment.device_id !== authorization.device_id ||
        assignment.repository !== authorization.repository || assignment.base_ref !== authorization.base_ref ||
        assignment.job_created_at !== job.created_at)
      return { status: 'MAX3_ASSIGNMENT_REVOKED', advanced: false };
    let task;
    try { task = await prepareRoadmapTask(repository, job.id); }
    catch (error) {
      if (!String(error?.code || '').startsWith('MAX3_')) throw error;
      return { status: 'MAX3_ASSIGNMENT_STALE', advanced: false };
    }
    if (authorization.scope[task.roadmapId] !== task.contractRevision ||
        JSON.stringify(task) !== JSON.stringify(assignment.task))
      return { status: 'MAX3_ASSIGNMENT_STALE', advanced: false };
    const mission = await syncMissionJournal(env.DB, job, task, authorization, control, 'PLANNING');
    if (assignment.owner_control_version !== control.owner_control_version) {
      if (!await resumeUnstartedAssignment(env, job, authorization, control))
        return { status: 'MAX3_ASSIGNMENT_RECONCILIATION_REQUIRED', advanced: false };
      return { status: 'MAX3_ASSIGNED', advanced: true, task, device_id: assignment.device_id };
    }
    if (env.MAX3_CI_OBSERVATION_ENABLED === 'true' && mission.state === 'COMMITTING' &&
        job.result_json?.max3_git_result) {
      // No new Companion or Git command; independently observe a published
      // receipt only after the owner has opted into the read-only policy.
      const {observeMax3Ci}=await import('./git-runner.js');
      const observed = await observeMax3Ci(env,job,{fetchImpl});
      if (observed.status === 'MAX3_CI_OBSERVED' && env.MEL_LORA_TRAINING_PROFILE === 'mimo') {
        try {
          const latest = await getAutonomyControl(env.DB);
          if (activeControl(latest) && latest.owner_control_version === control.owner_control_version &&
              !(await readMaintenanceFence(env.DB)).paused) {
            const { captureMimoMax3Feedback } = await import('../learning/mimo-feedback-loop.js');
            await captureMimoMax3Feedback(env, await repository.get(job.id));
          }
        } catch { /* never turn an observed CI receipt into a mission failure */ }
      }
      return observed;
    }
    if (env.MAX3_CODER_ENABLED === 'true' && env.MAX3_ORCHESTRATOR_ENABLED === 'true') {
      // The durable journal is the attempt authority. Older missions recorded
      // a budget of one; never silently expand it on a later runtime tick.
      const maxAttempts = mission.budget.maxAttempts;
      const checkpoint = job.result_json?.max3_checkpoint;
      if (maxAttempts > MAX3_MAX_ATTEMPTS ||
          (checkpoint && (!Array.isArray(checkpoint.attempts) || checkpoint.attempts.length > maxAttempts)))
        return { status: 'MAX3_ATTEMPT_BUDGET_RECONCILIATION_REQUIRED', advanced: false };
      // The correction loop (context admission, repair, resume, report) owns coder and git dispatch.
      if (['RECEIVED', 'VALIDATING', 'PLANNING'].includes(mission.state))
        await syncMissionJournal(env.DB, job, task, authorization, control, 'READING_CONTEXT');
      const codingEvidence = (await new Max3MissionJournal(env.DB).get(job.id))?.history?.find(event => event.to === 'CODING')?.evidence || null;
      const { driveMax3Mission } = await import('./mission-driver.js');
      // The physical command fences still perform the atomic authorization
      // checks. The correction loop must also stop reading, consulting and
      // scheduling when the original assignment/owner authority changes.
      const checkAuthority = async () => {
        try {
          const latest = await getAutonomyControl(env.DB);
          if (!enabled(env) || env.MAX3_CODER_ENABLED !== 'true' || env.MAX3_ORCHESTRATOR_ENABLED !== 'true' ||
              !activeControl(latest) || latest.owner_control_version !== assignment.owner_control_version ||
              latest.launch_approved_sha !== control.launch_approved_sha || (await readMaintenanceFence(env.DB)).paused)
            return false;
          const grant = await readAuthorization(env);
          const current = await repository.get(job.id);
          return grant?.authorization_id === assignment.authorization_id &&
            grant.owner_id === assignment.owner && grant.owner_id === String(env.MEL_PERMISSION_OWNER_ID || env.MELITURGOS_USER || '') &&
            grant.device_id === assignment.device_id && grant.repository === assignment.repository &&
            grant.base_ref === assignment.base_ref && grant.scope[task.roadmapId] === task.contractRevision &&
            current?.status === 'MAX3_ASSIGNED' && current.created_at === job.created_at &&
            JSON.stringify(current.result_json?.max3_assignment) === JSON.stringify(assignment) &&
            JSON.stringify(await prepareRoadmapTask(repository, job.id)) === JSON.stringify(task);
        } catch { return false; }
      };
      let missionConsult = consult;
      if (typeof missionConsult !== 'function' && env.MAX3_CHATGPT_CONSULT_ENABLED === 'true') {
        const { createMax3ChatGPTConsult } = await import('./chatgpt-consult.js');
        missionConsult = createMax3ChatGPTConsult({
          missionId: job.id, owner: authorization.owner_id,
          loadBus: async () => {
            const { createDefaultCapabilityBus } = await import('../capabilities/default-bus.js');
            return createDefaultCapabilityBus({ env, fetchImpl });
          },
          checkAuthority: async () => assignment.owner === String(env.MELITURGOS_USER || '') && await checkAuthority(),
        });
      }
      const driven = await (driver || driveMax3Mission)(env, job, task,
        { workerSha: control.launch_approved_sha, fetchImpl, consult: missionConsult, checkAuthority, maxAttempts });
      if (driven.status === 'MAX3_STOPPED') return driven;
      if (!await checkAuthority()) return { status: 'MAX3_STOPPED', advanced: false };
      const fresh = await repository.get(job.id);
      // A reserved or queued command is not a verified coder result. Recording
      // it as CODING would pin the journal to an attempt that can still fail.
      const coderReceipt = fresh?.result_json?.max3_coder?.command_id;
      if (coderReceipt && fresh.result_json.max3_coder_result?.command_id === coderReceipt &&
          !['CODING', 'APPLYING', 'TESTING', 'COMMITTING'].includes(mission.state))
        await syncMissionJournal(env.DB, fresh, task, authorization, control, 'CODING', { coder: `command:${coderReceipt}` });
      if (driven.status === 'MAX3_GIT_COMMITTED' && fresh?.result_json?.max3_git?.command_id)
        await syncMissionJournal(env.DB, fresh, task, authorization, control, 'COMMITTING', {
          // The ledger keeps the first CODING evidence; failed attempts stay archived in the job, never rewritten.
          ...(codingEvidence ? { coder: codingEvidence } : {}),
          git: `command:${fresh.result_json.max3_git.command_id}` });
      if (env.MEL_LORA_TRAINING_PROFILE === 'mimo') {
        try {
          if (await checkAuthority()) {
            const { captureMimoMax3Feedback } = await import('../learning/mimo-feedback-loop.js');
            await captureMimoMax3Feedback(env, fresh);
          }
        } catch { /* training observations do not block approved work */ }
      }
      return driven;
    }
    if (env.MAX3_CODER_ENABLED === 'true') {
      if (job.result_json?.max3_coder_result?.proposal) {
        if (['RECEIVED', 'VALIDATING', 'PLANNING', 'READING_CONTEXT'].includes(mission.state)) {
          const { runMax3Coder } = await import('./coder.js');
          const coder = await runMax3Coder(env, job, task, { workerSha: control.launch_approved_sha, fetchImpl });
          if (coder.status !== 'MAX3_CODER_ANSWERED') return coder;
          await syncMissionJournal(env.DB, job, task, authorization, control, 'CODING', { coder: `command:${coder.command_id}` });
        }
        const { runMax3Git } = await import('./git-runner.js');
        const result = await runMax3Git(env, job, { workerSha: control.launch_approved_sha, fetchImpl });
        if (result.status === 'MAX3_GIT_COMMITTED')
          await syncMissionJournal(env.DB, job, task, authorization, control, 'COMMITTING',
            { git: `command:${result.command_id}` });
        return result;
      }
      const { runMax3Coder } = await import('./coder.js');
      const result = await runMax3Coder(env, job, task, { workerSha: control.launch_approved_sha, fetchImpl });
      if (result.status === 'MAX3_CODER_ANSWERED')
        await syncMissionJournal(env.DB, job, task, authorization, control, 'CODING', { coder: `command:${result.command_id}` });
      return result;
    }
    return { status: 'MAX3_ASSIGNED', advanced: false, task, device_id: assignment.device_id };
  }
  const lease = await tryAcquireAutonomyRuntimeLease({ db: env.DB });
  if (!lease.acquired) return { status: 'MAX3_RUNTIME_LEASE_BUSY', advanced: false };
  try {
    const currentControl = await getAutonomyControl(env.DB);
    const currentAuthorization = await readAuthorization(env);
    if (!activeControl(currentControl) || currentControl.owner_control_version !== control.owner_control_version ||
        !currentAuthorization || currentAuthorization.authorization_id !== authorization.authorization_id)
      return { status: 'MAX3_AUTHORIZATION_CHANGED', advanced: false };
    let candidates = await repository.listActiveAutonomyJobs();
    if (!candidates.length && !onlyJobId) {
      if (repository.db !== env.DB || typeof repository.scopeAutonomyRuntimeWrites !== 'function')
        return { status: 'MAX3_RUNTIME_WRITE_AUTHORITY_REQUIRED', advanced: false };
      const roadmap = currentRoadmap().map(item =>
        isClosedRoadmapStatus(item.status) || (Object.hasOwn(authorization.scope, item.id) &&
          authorization.scope[item.id] === item.contract_revision)
          ? item : { ...item, status: 'BLOCKED_HUMAN' });
      const scoped = repository.scopeAutonomyRuntimeWrites({
        owner: lease.owner, controlVersion: currentControl.owner_control_version,
        max3Authorization: { owner: authorization.owner_id, id: authorization.authorization_id,
          device: authorization.device_id },
      });
      await new AutonomySupervisor({ repository: scoped, roadmap }).ensureNextJob();
      candidates = await repository.listActiveAutonomyJobs();
    }
    if (candidates.some(job => job.status === 'MAX3_ASSIGNED'))
      return { status: 'MAX3_ASSIGNMENT_CONFLICT', advanced: false };
    for (const job of candidates) {
      if (job.status !== 'QUEUED' || job.optional_context?.source !== 'autonomy-supervisor' ||
          (onlyJobId && onlyJobId !== job.id)) continue;
      let task;
      try { task = await prepareRoadmapTask(repository, job.id); }
      catch (error) {
        if (!String(error?.code || '').startsWith('MAX3_')) throw error;
        continue;
      }
      if (authorization.scope[task.roadmapId] !== task.contractRevision) continue;
      if (await assignMax3Mission(env, job, task, authorization, currentControl, lease)) {
        await syncMissionJournal(env.DB, job, task, authorization, currentControl, 'PLANNING');
        return { status: 'MAX3_ASSIGNED', advanced: true, task, device_id: authorization.device_id };
      }
      return { status: 'MAX3_ASSIGNMENT_CONFLICT', advanced: false };
    }
    return { status: 'MAX3_WAITING_ASSIGNMENT', advanced: false };
  } finally {
    await releaseAutonomyRuntimeLease({ db: env.DB, owner: lease.owner });
  }
}

