import { createCompanionSovereigntyExecutor } from '../portability/companion-sovereignty-executor.js';
import { evaluateOptionalAiResultProof } from '../devices/companion-compute-admission.js';
import { planSha256 } from '../portability/atomic-dispatch.mjs';
import { readMax3CommandFence, persistMax3CommandReceipt, createMax3SourceFence } from './command-authority.js';
import { createGitHubCodeReader } from '../capabilities/github-code-capabilities.js';
import { parse } from 'acorn';
import { admittedPromptSha, fitsCoderPrompt } from './context-budget.js';
import { auditEditContract, auditContractForTask, validAuditReplacement } from './audit-edit-contracts.js';

const model = 'mimo-v2.6:9b-q4_K_M';
const wait = status => ({ status, advanced: false });
async function prepareAuditPrompt(env, contract, workerSha, sourceFence) {
  if (!/^[a-f0-9]{40}$/.test(String(workerSha || ''))) return wait('MAX3_CODER_LAUNCH_SHA_REQUIRED');
  const options = { repository: env.MEL_GITHUB_REPOSITORY,
    branch: env.MEL_GITHUB_BRANCH || 'candidate/mel-clean-autonomy',
    token: String(env.MEL_GITHUB_TOKEN || ''), fetchImpl: sourceFence.fetch };
  const branchReader = createGitHubCodeReader(options);
  let source, head;
  try {
    head = await branchReader.head();
    await sourceFence.assertAuthority();
    if (!head.remote_verified) return wait('MAX3_CODER_CANDIDATE_UNVERIFIED');
    source = await createGitHubCodeReader({ ...options, pinnedSha: head.sha }).read(contract.path);
    const latest = await branchReader.head();
    await sourceFence.assertAuthority();
    if (!latest.remote_verified || latest.sha !== head.sha) return wait('MAX3_CODER_CANDIDATE_CHANGED');
  }
  catch (error) { return { ...wait('MAX3_CODER_SOURCE_UNAVAILABLE'), code: error?.code || 'CODE_READ_FAILED' }; }
  if (source.content.split(contract.before).length !== 2) return wait('MAX3_CODER_SOURCE_CHANGED');
  let contextDefinition;
  try {
    const declarations = parse(source.content, { ecmaVersion: 'latest', sourceType: 'module' }).body
      .map(node=>node.type==='ExportNamedDeclaration'?node.declaration:node)
      .filter(node => (node?.type === 'VariableDeclaration' &&
        node.declarations.some(declaration => declaration.id?.name === contract.contextSymbol)) ||
        (node?.type === 'FunctionDeclaration' && node.id?.name === contract.contextSymbol));
    if (declarations.length !== 1) return wait('MAX3_CODER_SOURCE_CHANGED');
    contextDefinition = source.content.slice(declarations[0].start, declarations[0].end);
  } catch { return wait('MAX3_CODER_SOURCE_CHANGED'); }
  return { content: `${contract.instruction} Retourne uniquement la ligne corrigée.\n${contextDefinition}\n${contract.before}\nTest de régression :\n${contract.regression}`,
    baseSha: head.sha, workerSha };
}

async function observe(env, receipt) {
  const db = env.DB;
  const row = await db.prepare('SELECT * FROM computer_commands WHERE id=? AND device_id=?')
    .bind(receipt.command_id, receipt.device_id).first();
  if (!row || row.session_id !== receipt.session_id || typeof row.plan_json !== 'string' ||
      await planSha256(row.plan_json) !== receipt.plan_sha256)
    return wait('MAX3_CODER_RECONCILIATION_REQUIRED');
  if (row.status === 'PENDING') return wait('MAX3_CODER_QUEUED');
  if (row.status === 'RUNNING') return wait('MAX3_CODER_RUNNING');
  if (row.status !== 'SUCCEEDED') return { ...wait('MAX3_CODER_FAILED'), code: row.error_code };
  try {
    const plan = JSON.parse(row.plan_json), result = JSON.parse(row.result_json);
    if (!evaluateOptionalAiResultProof({ plan, result }).ok)
      return wait('MAX3_CODER_RESULT_UNVERIFIED');
    const fence = await readMax3CommandFence({ env, row, plan, mode: 'result' });
    if (!fence.ok) return { ...wait('MAX3_CODER_RESULT_AUTHORITY_REQUIRED'), code: fence.code };
    const output = { command_id: row.id, text: result.outputs[0].text, context_admission_verified: false };
    const baseSha = plan.steps[0].payload.max3_base_sha;
    if (baseSha !== undefined) {
      const contract=auditContractForTask(fence.task);
      if (!contract || plan.steps[0].payload.max3_roadmap_id!==contract.roadmapId)
        return wait('MAX3_CODER_EDIT_SCOPE_INVALID');
      const text = output.text.trim();
      const match = /^```(?:javascript|js)?\s*\n([\s\S]*?)\n```$/i.exec(text);
      const line = match ? match[1].trim() : text;
      if (!await validAuditReplacement(contract,line)) return wait('MAX3_CODER_EDIT_INVALID');
      output.proposal = { base_sha: baseSha, worker_sha: plan.steps[0].payload.max3_worker_sha,
        path: contract.path, before: contract.before, after: line };
    }
    if (JSON.stringify(JSON.parse(fence.raw.result_json).max3_coder_result) !== JSON.stringify(output)) {
      const saved = await db.prepare(`UPDATE dev_jobs
        SET result_json=json_set(result_json,'$.max3_coder_result',json(?)),updated_at=?
        WHERE id=? AND EXISTS (SELECT 1 FROM computer_commands
          WHERE id=? AND device_id=? AND session_id=? AND plan_json=? AND status='SUCCEEDED'
            AND finished_at=? AND result_json=?) ${fence.sql}`)
        .bind(JSON.stringify(output), Math.max(Date.now(), Number(fence.raw.updated_at) + 1), fence.raw.id,
          row.id, row.device_id, row.session_id, row.plan_json, row.finished_at, row.result_json,
          ...fence.bindings).run();
      if (Number(saved?.meta?.changes) !== 1) return wait('MAX3_CODER_RESULT_AUTHORITY_REQUIRED');
    }
    return { status: 'MAX3_CODER_ANSWERED', advanced: false,
      command_id: row.id, response: result.outputs[0].text, context_admission_verified: false };
  } catch {
    return wait('MAX3_CODER_RESULT_UNVERIFIED');
  }
}

export async function runMax3Coder(env, job, task, { workerSha = null, fetchImpl = fetch, promptOverride = null, contextBaseSha = null, observeOnly = false } = {}) {
  if (env.MAX3_CODER_ENABLED !== 'true') return wait('MAX3_ASSIGNED');
  if (job.result_json?.max3_coder) return observe(env, job.result_json.max3_coder);
  if (observeOnly) return wait('MAX3_CODER_RECONCILIATION_REQUIRED');
  const digest = String(env.MAX3_MIMO_MODEL_DIGEST || '');
  if (!/^[a-f0-9]{64}$/.test(digest)) return wait('MAX3_CODER_MODEL_DIGEST_REQUIRED');
  const deviceId = job.result_json.max3_assignment.device_id;
  const device = await env.DB.prepare('SELECT metadata FROM computer_devices WHERE id=?').bind(deviceId).first();
  let metadata;
  try { metadata = JSON.parse(device?.metadata || '{}'); } catch { return wait('MAX3_CODER_DEVICE_INVALID'); }
  const profile = metadata.local_compute_profile;
  if (!['light', 'balanced', 'performance'].includes(profile)) return wait('MAX3_CODER_PROFILE_REQUIRED');
  let content = `Propose une petite tâche de développement pour cette mission, sans générer de code :\n${task.goal}`;
  const hasPromptOverride = typeof promptOverride === 'string' && !!promptOverride.trim();
  const requiresContext = hasPromptOverride || env.MAX3_ORCHESTRATOR_ENABLED === 'true' ||
    Object.hasOwn(job.result_json, 'max3_checkpoint');
  const promptSha = requiresContext && hasPromptOverride
    ? admittedPromptSha(job.result_json.max3_checkpoint, [{ role: 'user', content: promptOverride }], { requirePending: true })
    : null;
  if (requiresContext && !promptSha) return wait('MAX3_CODER_CONTEXT_PROOF_INVALID');
  let editBaseSha, editWorkerSha;
  const contract=auditContractForTask(task);
  if (auditEditContract(task.roadmapId) && !contract) return wait('MAX3_CODER_SCOPE_INVALID');
  if (contract) {
    const prepared = await prepareAuditPrompt(env, contract, workerSha, createMax3SourceFence({ env, job, workerSha, fetchImpl }));
    if (!prepared.content) return prepared;
    // The correction-loop prompt must describe the very same remote revision
    // as the edit plan. A branch can advance between the driver's read and
    // this independently fenced preparation. Never bind stale context to it.
    if (hasPromptOverride &&
        contextBaseSha !== prepared.baseSha)
      return wait('MAX3_CODER_CONTEXT_BASE_MISMATCH');
    content = prepared.content;
    editBaseSha = prepared.baseSha;
    editWorkerSha = prepared.workerSha;
  }
  // The orchestrator's admitted context replaces the prompt but never the source pinning, model, or edit validation.
  if (hasPromptOverride) content = promptOverride;
  if (!fitsCoderPrompt(content, { scoped: Boolean(contract) || hasPromptOverride })) return wait('MAX3_CODER_CONTEXT_TOO_LARGE');
  const execute = createCompanionSovereigntyExecutor(env, {
    deviceId, timeoutMs: 120000, originEngine: 'MAX3', bindReceiptToPlan: true,
    persistReceipt: (receipt, _signal, { sessionId, planJson }) =>
      persistMax3CommandReceipt({ env, job, receipt, sessionId, planJson }),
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
  const result = await execute({ capability: 'sovereignty.ai', action: 'invoke', payload: {
    max3_job_id: job.id, ...(editBaseSha ? { max3_base_sha: editBaseSha, max3_worker_sha: editWorkerSha, max3_roadmap_id:contract.roadmapId } : {}),
    ...(promptSha ? { max3_context_sha256: promptSha } : {}),
    model, model_digest: digest, local_only: true,
    required_compute_profile: profile, messages: [{ role: 'user', content }],
    temperature: 0, max_tokens: 256,
  } });
  const current = await env.DB.prepare('SELECT result_json FROM dev_jobs WHERE id=?').bind(job.id).first();
  const receipt = current && JSON.parse(current.result_json)?.max3_coder;
  if (receipt) return observe(env, receipt);
  return { ...wait('MAX3_CODER_NOT_SUBMITTED'), code: result?.code || 'MAX3_CODER_RECEIPT_REQUIRED' };
}
