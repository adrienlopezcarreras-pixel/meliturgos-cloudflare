import { createCompanionSovereigntyExecutor } from '../portability/companion-sovereignty-executor.js';
import { evaluateOptionalAiResultProof } from '../devices/companion-compute-admission.js';
import { planSha256 } from '../portability/atomic-dispatch.mjs';
import { readMax3CommandFence } from './command-authority.js';
import { createGitHubCodeReader } from '../capabilities/github-code-capabilities.js';
import { parse } from 'acorn';
import { MAX3_CONTEXT_BYTES } from './context-budget.js';

const model = 'mimo-v2.6:9b-q4_K_M';
const wait = status => ({ status, advanced: false });
const auditPath = 'src/diagnostics/domain-audit.js';
const auditLine = 'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS);';
const correctedAuditLine = 'const week = events.filter(row => time(row?.created_at) >= now - WEEK_MS && time(row?.created_at) <= now);';
const ast = source => JSON.stringify(parse(source, { ecmaVersion: 'latest', sourceType: 'module' }),
  (key, value) => ['start', 'end', 'raw'].includes(key) ? undefined : value);
const correctedAuditAst = ast(correctedAuditLine);

async function prepareAuditPrompt(env, task, workerSha, fetchImpl) {
  if (!/^[a-f0-9]{40}$/.test(String(workerSha || ''))) return wait('MAX3_CODER_LAUNCH_SHA_REQUIRED');
  if (!task.files.includes(auditPath)) return wait('MAX3_CODER_SCOPE_INVALID');
  const options = { repository: env.MEL_GITHUB_REPOSITORY,
    branch: env.MEL_GITHUB_BRANCH || 'candidate/mel-clean-autonomy',
    token: String(env.MEL_GITHUB_TOKEN || ''), fetchImpl };
  const branchReader = createGitHubCodeReader(options);
  let source, head;
  try {
    head = await branchReader.head();
    if (!head.remote_verified) return wait('MAX3_CODER_CANDIDATE_UNVERIFIED');
    source = await createGitHubCodeReader({ ...options, pinnedSha: head.sha }).read(auditPath);
    if ((await branchReader.head()).sha !== head.sha) return wait('MAX3_CODER_CANDIDATE_CHANGED');
  }
  catch (error) { return { ...wait('MAX3_CODER_SOURCE_UNAVAILABLE'), code: error?.code || 'CODE_READ_FAILED' }; }
  if (source.content.split(auditLine).length !== 2) return wait('MAX3_CODER_SOURCE_CHANGED');
  let timeDefinition;
  try {
    const declarations = parse(source.content, { ecmaVersion: 'latest', sourceType: 'module' }).body
      .filter(node => node.type === 'VariableDeclaration' &&
        node.declarations.some(declaration => declaration.id?.name === 'time'));
    if (declarations.length !== 1) return wait('MAX3_CODER_SOURCE_CHANGED');
    timeDefinition = source.content.slice(declarations[0].start, declarations[0].end);
  } catch { return wait('MAX3_CODER_SOURCE_CHANGED'); }
  return { content: `Corrige uniquement cette ligne de auditChat pour exclure les événements futurs. Retourne uniquement la ligne corrigée.\n${timeDefinition}\n${auditLine}\nTest de régression (assert.deepEqual) :\nconst now=Date.parse('2026-10-24T10:00:00Z');\nassert.deepEqual(auditChat([{id:'future',created_at:now+1,response_excerpt:'{"name":"d1.query","arguments":{}}'}],{now}),[]);`,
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
      if (fence.task.roadmapId !== 'MEL-AUDIT-03' || !fence.task.files.includes(auditPath))
        return wait('MAX3_CODER_EDIT_SCOPE_INVALID');
      const text = output.text.trim();
      const match = /^```(?:javascript|js)?\s*\n([\s\S]*?)\n```$/i.exec(text);
      const line = match ? match[1].trim() : text;
      let proposalAst;
      try { proposalAst = ast(line); } catch { return wait('MAX3_CODER_EDIT_INVALID'); }
      if (proposalAst !== correctedAuditAst)
        return wait('MAX3_CODER_EDIT_INVALID');
      output.proposal = { base_sha: baseSha, worker_sha: plan.steps[0].payload.max3_worker_sha,
        path: auditPath, before: auditLine, after: line };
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
  let editBaseSha, editWorkerSha;
  if (task.roadmapId === 'MEL-AUDIT-03') {
    const prepared = await prepareAuditPrompt(env, task, workerSha, fetchImpl);
    if (!prepared.content) return prepared;
    // The correction-loop prompt must describe the very same remote revision
    // as the edit plan. A branch can advance between the driver's read and
    // this independently fenced preparation. Never bind stale context to it.
    if (typeof promptOverride === 'string' && promptOverride.trim() &&
        contextBaseSha !== prepared.baseSha)
      return wait('MAX3_CODER_CONTEXT_BASE_MISMATCH');
    content = prepared.content;
    editBaseSha = prepared.baseSha;
    editWorkerSha = prepared.workerSha;
  }
  // The orchestrator's admitted context replaces the prompt but never the source pinning, model, or edit validation.
  if (typeof promptOverride === 'string' && promptOverride.trim()) content = promptOverride;
  if (new TextEncoder().encode(content).length > (promptOverride ? MAX3_CONTEXT_BYTES : 1200)) return wait('MAX3_CODER_CONTEXT_TOO_LARGE');
  const execute = createCompanionSovereigntyExecutor(env, {
    deviceId, timeoutMs: 120000, originEngine: 'MAX3', bindReceiptToPlan: true,
    persistReceipt: async receipt => {
      const current = await env.DB.prepare('SELECT result_json,updated_at FROM dev_jobs WHERE id=? AND status=?')
        .bind(job.id, 'MAX3_ASSIGNED').first();
      if (!current || current.result_json !== JSON.stringify(job.result_json) ||
          current.updated_at !== job.updated_at) return false;
      const updated = await env.DB.prepare(`UPDATE dev_jobs
        SET result_json=json_set(result_json,'$.max3_coder',json(?)),updated_at=?
        WHERE id=? AND status='MAX3_ASSIGNED' AND updated_at=? AND result_json=?
          AND json_type(result_json,'$.max3_coder') IS NULL`)
        .bind(JSON.stringify(receipt), Math.max(Date.now(), Number(current.updated_at) + 1),
          job.id, current.updated_at, current.result_json).run();
      return Number(updated?.meta?.changes) === 1;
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
  const result = await execute({ capability: 'sovereignty.ai', action: 'invoke', payload: {
    max3_job_id: job.id, ...(editBaseSha ? { max3_base_sha: editBaseSha, max3_worker_sha: editWorkerSha } : {}),
    model, model_digest: digest, local_only: true,
    required_compute_profile: profile, messages: [{ role: 'user', content }],
    temperature: 0, max_tokens: 256,
  } });
  const current = await env.DB.prepare('SELECT result_json FROM dev_jobs WHERE id=?').bind(job.id).first();
  const receipt = current && JSON.parse(current.result_json)?.max3_coder;
  if (receipt) return observe(env, receipt);
  return { ...wait('MAX3_CODER_NOT_SUBMITTED'), code: result?.code || 'MAX3_CODER_RECEIPT_REQUIRED' };
}
