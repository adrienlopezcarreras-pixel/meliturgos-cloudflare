import { createCompanionSovereigntyExecutor } from '../portability/companion-sovereignty-executor.js';
import { createGitHubCodeReader } from '../capabilities/github-code-capabilities.js';
import { planSha256 } from '../portability/atomic-dispatch.mjs';
import { assertWritableRef } from './isolation.js';
import { readMax3CommandFence } from './command-authority.js';
import { auditEditContract, auditContractForTask, auditProposalMatches } from './audit-edit-contracts.js';

const signerPattern = /^(?:SHA256:[A-Za-z0-9+/]{43}|[A-F0-9]{40}|[A-F0-9]{64})$/;
const wait = status => ({ status, advanced: false });

async function observe(env, receipt) {
  const row = await env.DB.prepare('SELECT * FROM computer_commands WHERE id=? AND device_id=?')
    .bind(receipt.command_id, receipt.device_id).first();
  if (!row || row.session_id !== receipt.session_id || typeof row.plan_json !== 'string' ||
      await planSha256(row.plan_json) !== receipt.plan_sha256)
    return wait('MAX3_GIT_RECONCILIATION_REQUIRED');
  if (row.status === 'PENDING') return wait('MAX3_GIT_QUEUED');
  if (row.status === 'RUNNING') return wait('MAX3_GIT_RUNNING');
  if (row.status !== 'SUCCEEDED') return { ...wait('MAX3_GIT_FAILED'), code: row.error_code };
  let plan, output;
  try {
    plan = JSON.parse(row.plan_json);
    const result = JSON.parse(row.result_json);
    if (!Array.isArray(result.outputs) || result.outputs.length !== 1) return wait('MAX3_GIT_RESULT_INVALID');
    output = result.outputs[0];
  } catch { return wait('MAX3_GIT_RESULT_INVALID'); }
  const payload = plan?.steps?.[0]?.payload;
  const contract=auditEditContract(payload?.max3_roadmap_id);
  if (!await auditProposalMatches(contract,payload?.proposal) || output?.action !== 'sovereignty.source_control.max3_audit' ||
      !/^[a-f0-9]{40}$/.test(output.commit_sha || '') || output.commit_sha === payload?.max3_base_sha ||
      output.base_sha !== payload?.max3_base_sha || output.worker_sha !== payload?.max3_worker_sha ||
      output.roadmap_id !== contract.roadmapId || output.path !== contract.path ||
      output.signature_verified !== true || !signerPattern.test(output.signer_fingerprint || '') ||
      output.signer_fingerprint !== payload?.max3_signer_fingerprint ||
      !refAllowed(output.result_ref, row.id) ||
      JSON.stringify(output.tests) !== JSON.stringify(contract.tests))
    return wait('MAX3_GIT_RESULT_INVALID');
  const fence = await readMax3CommandFence({ env, row, plan, mode: 'result' });
  if (!fence.ok) return { ...wait('MAX3_GIT_RESULT_AUTHORITY_REQUIRED'), code: fence.code };
  const proof = { command_id: row.id, commit_sha: output.commit_sha, base_sha: output.base_sha,
    worker_sha: output.worker_sha, path: output.path, tests: output.tests, result_ref: output.result_ref,
    signature_verified: true, signer_fingerprint: output.signer_fingerprint, roadmap_id:contract.roadmapId };
  const persisted = JSON.parse(fence.raw.result_json);
  const report = {
    schema: 'mel.max3.mission-report/v1', mission_id: fence.raw.id,
    roadmap_id: fence.task.roadmapId, objective: fence.task.goal,
    state: 'COMMIT_REPORTED_CI_UNVERIFIED', mission_completed: false,
    model: 'mimo-v2.6:9b-q4_K_M', model_evidence: 'COMPANION_REPORTED',
    recorded_steps: ['ASSIGNMENT', 'CODER_RESULT', 'GIT_RECEIPT'],
    files_reported: [output.path],
    tests_reported: output.tests.map(name => ({ name, reported_outcome: 'PASSED',
      source: 'COMPANION', independently_verified: false })),
    coder_command_id: persisted.max3_coder?.command_id || null,
    git_command_id: row.id, commit_sha: output.commit_sha, reported_parent_sha: output.base_sha,
    result_ref: output.result_ref, ci_verified: false, physical_qualification_verified: false,
    git_signature: { source: 'COMPANION', reported_verified: true,
      signer_fingerprint: output.signer_fingerprint, independently_verified: false },
    attempts: null, gpt_consultations: null, errors: null,
    started_at: fence.raw.created_at, reported_at: row.finished_at,
    elapsed_to_git_ms: Number.isSafeInteger(fence.raw.created_at) && row.finished_at >= fence.raw.created_at
      ? row.finished_at - fence.raw.created_at : null,
    blockers: ['CI_UNVERIFIED', 'PHYSICAL_QUALIFICATION_UNVERIFIED'],
  };
  const existing = persisted.max3_git_result, existingReport = persisted.max3_report;
  const hasProof = existing !== undefined && existing !== null;
  const hasReport = existingReport !== undefined && existingReport !== null;
  if ((hasProof && JSON.stringify(existing) !== JSON.stringify(proof)) ||
      (hasReport && JSON.stringify(existingReport) !== JSON.stringify(report)))
    return wait('MAX3_GIT_RECONCILIATION_REQUIRED');
  if (!hasProof || !hasReport) {
    const saved = await env.DB.prepare(`UPDATE dev_jobs
      SET result_json=json_set(result_json,'$.max3_git_result',json(?),'$.max3_report',json(?)),updated_at=?
      WHERE id=? AND EXISTS (SELECT 1 FROM computer_commands
        WHERE id=? AND device_id=? AND session_id=? AND plan_json=? AND status='SUCCEEDED'
          AND finished_at=? AND result_json=?) ${fence.sql}`)
      .bind(JSON.stringify(proof), JSON.stringify(report), Math.max(Date.now(), Number(fence.raw.updated_at) + 1), fence.raw.id,
        row.id, row.device_id, row.session_id, row.plan_json, row.finished_at, row.result_json,
        ...fence.bindings).run();
    if (Number(saved?.meta?.changes) !== 1) return wait('MAX3_GIT_RESULT_AUTHORITY_REQUIRED');
  }
  return { status: 'MAX3_GIT_COMMITTED', advanced: false, ...proof, ci_verified: false, report };
}

export async function runMax3Git(env, job, { workerSha, fetchImpl = fetch } = {}) {
  if (job.result_json?.max3_git) return observe(env, job.result_json.max3_git);
  const proposal = job.result_json?.max3_coder_result?.proposal;
  const assignment = job.result_json?.max3_assignment;
  if (!proposal || !assignment || !/^[a-f0-9]{40}$/.test(workerSha || ''))
    return wait('MAX3_GIT_INPUT_REQUIRED');
  const contract=auditContractForTask(assignment.task);
  if (!await auditProposalMatches(contract,proposal)) return wait('MAX3_GIT_PROPOSAL_INVALID');
  if (proposal.worker_sha !== workerSha) return wait('MAX3_GIT_LAUNCH_CHANGED');
  const reader = createGitHubCodeReader({ repository: assignment.repository, branch: assignment.base_ref,
    token: String(env.MEL_GITHUB_TOKEN || ''), fetchImpl });
  let head;
  try { head = await reader.head(); }
  catch { return wait('MAX3_GIT_BASE_UNAVAILABLE'); }
  if (!head.remote_verified || head.sha !== proposal.base_sha) return wait('MAX3_GIT_BASE_CHANGED');
  const device = await env.DB.prepare('SELECT metadata FROM computer_devices WHERE id=?')
    .bind(assignment.device_id).first();
  let metadata;
  try { metadata = JSON.parse(device?.metadata || '{}'); }
  catch { return wait('MAX3_GIT_DEVICE_INVALID'); }
  const version = /^(\d+)\.(\d+)\.(\d+)$/.exec(String(metadata.engine_version || ''));
  if (!version || Number(version[1]) < 1 ||
      (Number(version[1]) === 1 && Number(version[2]) < 5) ||
      (Number(version[1]) === 1 && Number(version[2]) === 5 && Number(version[3]) < 52))
    return wait('MAX3_GIT_ENGINE_UPDATE_REQUIRED');
  const signer=env.MAX3_GIT_SIGNER_FINGERPRINT;
  if (typeof signer !== 'string' || signer !== signer.trim() || !signerPattern.test(signer))
    return wait('MAX3_GIT_SIGNER_REQUIRED');
  const execute = createCompanionSovereigntyExecutor(env, {
    deviceId: assignment.device_id, timeoutMs: 120000, originEngine: 'MAX3', bindReceiptToPlan: true,
    persistReceipt: async receipt => {
      const current = await env.DB.prepare('SELECT result_json,updated_at FROM dev_jobs WHERE id=? AND status=?')
        .bind(job.id, 'MAX3_ASSIGNED').first();
      if (!current || current.result_json !== JSON.stringify(job.result_json) ||
          current.updated_at !== job.updated_at) return false;
      const saved = await env.DB.prepare(`UPDATE dev_jobs
        SET result_json=json_set(result_json,'$.max3_git',json(?)),updated_at=?
        WHERE id=? AND status='MAX3_ASSIGNED' AND updated_at=? AND result_json=?
          AND json_type(result_json,'$.max3_git') IS NULL`)
        .bind(JSON.stringify(receipt), Math.max(Date.now(), Number(current.updated_at) + 1),
          job.id, current.updated_at, current.result_json).run();
      return Number(saved?.meta?.changes) === 1;
    },
    dispatchReserved: async (receipt, { sessionId, planJson }) => {
      const row = { id: receipt.command_id, device_id: receipt.device_id, session_id: sessionId, plan_json: planJson };
      const fence = await readMax3CommandFence({ env, row, plan: JSON.parse(planJson) });
      if (!fence.ok) return { confirmed: false };
      const inserted = await env.DB.prepare(`INSERT INTO computer_commands(id,device_id,session_id,plan_json,status,created_at)
        SELECT ?,?,?,?,'PENDING',? WHERE 1=1 ${fence.sql}`)
        .bind(row.id, row.device_id, row.session_id, row.plan_json, receipt.prepared_at, ...fence.bindings).run();
      return { confirmed: Number(inserted?.meta?.changes) === 1 };
    },
  });
  const result = await execute({ capability: 'sovereignty.source_control', action: 'max3_audit', payload: {
    max3_job_id: job.id, max3_base_sha: proposal.base_sha, max3_worker_sha: workerSha,
    repository: assignment.repository, branch: assignment.base_ref,
    max3_signer_fingerprint: signer, max3_roadmap_id:contract.roadmapId, proposal,
  } });
  const current = await env.DB.prepare('SELECT result_json FROM dev_jobs WHERE id=?').bind(job.id).first();
  const receipt = current && JSON.parse(current.result_json)?.max3_git;
  if (receipt) return observe(env, receipt);
  return { ...wait('MAX3_GIT_NOT_SUBMITTED'), code: result?.code || 'MAX3_GIT_RECEIPT_REQUIRED' };
}

function refAllowed(ref, id) {
  try { assertWritableRef(ref, id); return true; } catch { return false; }
}

// Observe only a previously recorded receipt. This path cannot reserve or
// dispatch a Companion command, and never changes the original report.
export async function observeMax3Ci(env,job,{fetchImpl=fetch}={}) {
  if(env.MAX3_CI_OBSERVATION_ENABLED!=='true')return wait('MAX3_CI_DISABLED');
  const receipt=job.result_json?.max3_git;
  if(!receipt||!job.result_json?.max3_git_result)return wait('MAX3_CI_RECEIPT_REQUIRED');
  const validated=await observe(env,receipt);
  if(validated.status!=='MAX3_GIT_COMMITTED')return validated;
  const {inspectMax3GitHubCI,parseMax3CiPolicy,reconcileMax3CiObservation}=await import('./ci-observation.js');
  const policy=parseMax3CiPolicy(env.MAX3_CI_REQUIRED_POLICY_JSON);
  if(!policy)return wait('MAX3_CI_POLICY_REQUIRED');
  const row=await env.DB.prepare('SELECT * FROM computer_commands WHERE id=? AND device_id=?')
    .bind(receipt.command_id,receipt.device_id).first();
  if(!row)return wait('MAX3_CI_RECEIPT_REQUIRED');
  const plan=JSON.parse(row.plan_json);
  const initial=await readMax3CommandFence({env,row,plan,mode:'result'});
  if(!initial.ok)return wait('MAX3_CI_AUTHORITY_REQUIRED');
  const stored=JSON.parse(initial.raw.result_json);
  const proof=stored.max3_git_result;
  let output;
  try {
    const outputs=JSON.parse(row.result_json).outputs;
    if(!Array.isArray(outputs)||outputs.length!==1)return wait('MAX3_CI_RECEIPT_REQUIRED');
    output=outputs[0];
  } catch{return wait('MAX3_CI_RECEIPT_REQUIRED');}
  if(JSON.stringify(proof)!==JSON.stringify(job.result_json.max3_git_result)||
    proof?.commit_sha!==validated.commit_sha||proof.command_id!==validated.command_id||
    output?.action!=='sovereignty.source_control.max3_audit'||
    Object.entries(proof).some(([key,value])=>key!=='command_id'&&JSON.stringify(output[key])!==JSON.stringify(value)))
    return wait('MAX3_CI_RECEIPT_REQUIRED');
  const readFence=async()=>{
    if(env.MAX3_CI_OBSERVATION_ENABLED!=='true'||JSON.stringify(parseMax3CiPolicy(env.MAX3_CI_REQUIRED_POLICY_JSON))!==JSON.stringify(policy))
      return null;
    const latest=await env.DB.prepare('SELECT * FROM computer_commands WHERE id=? AND device_id=?')
      .bind(receipt.command_id,receipt.device_id).first();
    if(!latest||latest.plan_json!==row.plan_json||latest.result_json!==row.result_json||
      latest.finished_at!==row.finished_at)return null;
    const fence=await readMax3CommandFence({env,row:latest,plan,mode:'result'});
    return fence.ok&&fence.raw.result_json===initial.raw.result_json&&fence.raw.updated_at===initial.raw.updated_at?fence:null;
  };
  const observed=await inspectMax3GitHubCI({repository:initial.assignment.repository,task:initial.task,
    proposal:stored.max3_coder_result.proposal,proof,policy,token:env.MEL_GITHUB_TOKEN,
    fetchImpl,checkAuthority:async()=>!!await readFence()});
  const update=reconcileMax3CiObservation({observed,proof,repository:initial.assignment.repository,
    previous:stored.max3_ci_observation,lastVerified:stored.max3_ci_last_verified});
  if(!update)return wait('MAX3_CI_AUTHORITY_REQUIRED');
  const fence=await readFence();
  if(!fence)return wait('MAX3_CI_AUTHORITY_REQUIRED');
  // The exact receipt and current authorization guard both the latest
  // observation and its historical green evidence in one atomic write.
  if(update.changed) {
    const saved=await env.DB.prepare(`UPDATE dev_jobs
      SET result_json=json_set(result_json,'$.max3_ci_observation',json(?),'$.max3_ci_last_verified',json(?)),updated_at=?
      WHERE id=? AND EXISTS (SELECT 1 FROM computer_commands
        WHERE id=? AND device_id=? AND session_id=? AND plan_json=? AND status='SUCCEEDED'
          AND finished_at=? AND result_json=?) ${fence.sql}`)
      .bind(JSON.stringify(update.current),JSON.stringify(update.lastVerified),Math.max(Date.now(),Number(fence.raw.updated_at)+1),job.id,
        row.id,row.device_id,row.session_id,row.plan_json,row.finished_at,row.result_json,...fence.bindings).run();
    if(Number(saved?.meta?.changes)!==1)return wait('MAX3_CI_AUTHORITY_REQUIRED');
  }
  return {...wait(update.current.status),ci_observation:update.current,mission_completed:false};
}
