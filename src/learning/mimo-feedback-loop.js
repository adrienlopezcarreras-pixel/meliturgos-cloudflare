// MiMo learning observations are NOT lessons. Capture only references and
// digests; the source chat/command archive remains the private source of truth.
// A capture failure is non-blocking and cannot authorize an action or training.
import { sha256Hex } from '../max3/sha256.js';

export const MIMO_FEEDBACK_KIND = 'MIMO_FEEDBACK_PENDING';
const HASH = /^sha256:[a-f0-9]{64}$/;
const GIT_SHA = /^[a-f0-9]{40}$/;
const SAFE_ID = /^[a-zA-Z0-9_.:@/-]{1,200}$/;
const CODE = /^[A-Z][A-Z0-9_]{1,119}$/;
const digest = value => 'sha256:' + sha256Hex(String(value ?? ''));
const ref = value => typeof value === 'string' && SAFE_ID.test(value) ? value : null;
const code = value => typeof value === 'string' && CODE.test(value) ? value : null;
const json = value => JSON.stringify(value);
// Bare budget codes also describe time, tokens, neurons and retry limits.
// Classify only explicit monetary signals, including a missing zero-cost proof.
const costCode = value => /(?:^|_)(?:PAID|COST|PAYMENT|BILLING|MONETARY|MONEY|PRICE|PRICING|FINANCIAL|PURCHASE|EURO_BUDGET)(?:_|$)/.test(value || '');
const toolCode = row => {
  const error = code(row?.error), reason = code(row?.code);
  return costCode(reason) && !costCode(error) ? reason : error || reason;
};
const STOP = /(?:^|_)(?:STOPPED|REVOKED|PAUSED|EXPIRED)(?:_|$)/;
const timestamp = value => Number.isSafeInteger(value) && value > 0 ? value : Date.now();

export function mimoFeedbackEnabled(env = {}) {
  return env.MEL_LORA_TRAINING_PROFILE === 'mimo'
    && env.MEL_MIMO_FEEDBACK_CAPTURE !== 'false'
    && String(env.MEL_RUNTIME_ENV || '').toLowerCase() !== 'preview';
}

function incident({ source, source_ref, reasons, fingerprints, consultations = [], state, private_data = false, at }) {
  // Identity does not include observation timestamps so restarts are idempotent.
  const identity = { source, source_ref, reasons, fingerprints, consultations, state, private_data: private_data === true };
  return {
    schema: 'mel.mimo-feedback/v1', id: 'mimo-feedback:' + sha256Hex(json(identity)),
    source, source_ref, reasons, fingerprints, consultations, state,
    private_data: private_data === true,
    validation: { validated: false, independent_review_required: true },
    training_authorized: false, promotion_authorized: false, created_at: timestamp(at),
  };
}

export function buildMimoChatFeedback({ conversationId, requestId, input, response,
  quality, failedTools = [], consultations = [], uncertain = false,
  inferenceUnavailable = false, negativeFeedback = false, privateData = false,
  costRequiresOwner = false, at } = {}) {
  const conversation = ref(conversationId);
  if (!conversation || typeof input !== 'string' || !input.trim()) return null;
  const toolCodes = failedTools.map(toolCode).filter(Boolean);
  const issueCodes = (Array.isArray(quality?.issues) ? quality.issues : [])
    .map(row => code(row?.code)).filter(Boolean);
  const advice = [...new Set(consultations.map(row => ref(row?.id)).filter(Boolean))].sort().slice(0, 10);
  const reasons = [...new Set([
    ...(quality?.ok === false ? ['RESPONSE_QUALITY_FAILED', ...issueCodes] : []),
    ...(failedTools.length ? ['TOOL_FAILED', ...toolCodes] : []),
    ...(uncertain ? ['MODEL_UNCERTAIN'] : []),
    ...(inferenceUnavailable ? ['MODEL_UNAVAILABLE'] : []),
    ...(negativeFeedback ? ['OWNER_NEGATIVE_FEEDBACK'] : []),
    ...(advice.length ? ['GPT_CONSULTATION_REQUESTED'] : []),
    ...(costRequiresOwner ? ['OWNER_COST_DECISION_REQUIRED'] : []),
  ])].sort().slice(0, 24);
  if (!reasons.length) return null;
  // The bounded display list can omit the monetary code after sorting.
  const cost = costRequiresOwner || toolCodes.some(costCode) || (quality?.ok === false && issueCodes.some(costCode));
  return incident({
    source: 'CHAT', source_ref: { conversation_id: conversation, request_id: ref(requestId) },
    reasons, fingerprints: { input_sha256: digest(input), response_sha256: digest(response) },
    consultations: advice,
    state: cost ? 'WAIT_OWNER_COST_REPORT' : 'WAIT_VERIFIED_CORRECTION',
    private_data: privateData, at,
  });
}

// A monetary block gets its own report, never a global mission stop.
// Do not confuse time/token budgets with actual financial requests.
export function buildMimoCostReport(toolResults = []) {
  const rows = toolResults.filter(r=>r?.status==='FAILED' && costCode(toolCode(r)));
  if (!rows.length) return null;
  const blocked = [...new Set(rows.map(r=>ref(r.capability)).filter(Boolean))].sort().slice(0,10);
  return {status:'WAIT_OWNER_COST_REPORT',blocked_capabilities:blocked,estimated_amount:null,currency:null,
    cost_verified:false,expense_authorized:false,other_tasks_blocked:false,
    text:'Une action nécessitant potentiellement un paiement n’a pas été exécutée. Le coût exact reste à vérifier. Je peux préparer un devis et chercher une solution gratuite avant de te demander une autorisation distincte. Les autres actions autorisées restent indépendantes.'};
}

export function buildMimoGptAdviceFeedback({ conversationId, consultationId, answer, at } = {}) {
  const conversation = ref(conversationId), consultation = ref(consultationId);
  if (!conversation || !consultation || typeof answer !== 'string' || !answer.trim()) return null;
  return incident({ source: 'GPT_ADVICE',
    source_ref: { conversation_id: conversation, consultation_id: consultation },
    reasons: ['GPT_ADVICE_UNVERIFIED'], fingerprints: { answer_sha256: digest(answer) },
    consultations: [consultation], state: 'WAIT_VERIFIED_CORRECTION', private_data: true, at });
}

export function buildMimoMax3Feedback(job, { at } = {}) {
  const jobId = ref(job?.id), result = job?.result_json, cp = result?.max3_checkpoint;
  if (!jobId || !cp || !Array.isArray(cp.attempts) || cp.attempts.length > 4) return [];
  const consultations = (Array.isArray(cp.consultations) ? cp.consultations : [])
    .filter(row => row?.status === 'ANSWERED' || row?.status === 'PENDING')
    .map(row => ref(row.id)).filter(Boolean).sort().slice(0, 4);
  const failed = cp.attempts.flatMap((row, i) => {
    const reason = code(row?.failure_kind);
    if (!row || !['FAILED', 'CONTEXT_REJECTED', 'BLOCKED'].includes(row.result)
        || !reason || STOP.test(reason)) return [];
    return [incident({ source: 'MAX3', source_ref: { job_id: jobId, attempt: i + 1 },
      reasons: ['MAX3_ATTEMPT_UNSUCCESSFUL', reason].sort(),
      fingerprints: { prompt_sha256: /^[a-f0-9]{64}$/.test(row.context?.prompt_sha256 || '') ?
        'sha256:' + row.context.prompt_sha256 : null, failure_sha256: digest(row.fingerprint || reason) },
      consultations: [], // correlation remains in the checkpoint, not guessed per attempt
      state: costCode(reason) ? 'WAIT_OWNER_COST_REPORT' : 'WAIT_VERIFIED_CORRECTION', at })];
  });
  const observation = result.max3_ci_observation;
  const final = cp.attempts.at(-1), commit = result.max3_git_result, coder = result.max3_coder_result;
  const gitId = ref(commit?.command_id), coderId = ref(coder?.command_id);
  // Green here only means a candidate now warrants independent Teacher review.
  if (failed.length && final?.result === 'COMMITTED' && final.tests_ok === true
      && observation?.status === 'MAX3_CI_OBSERVED' && observation.verified === true
      && GIT_SHA.test(commit?.commit_sha || '') && observation.commit_sha === commit.commit_sha
      && gitId && coderId && gitId !== coderId
      && observation.command_id === gitId && coderId === result.max3_coder?.command_id
      && typeof coder?.text === 'string' && coder.text.trim()) {
    failed.push(incident({ source: 'MAX3_CORRECTION_CANDIDATE',
      source_ref: { job_id: jobId, commit_sha: commit.commit_sha, command_id: gitId,
        coder_command_id: coderId },
      reasons: ['MAX3_CORRECTION_CI_OBSERVED'], fingerprints: {
        response_sha256: digest(coder.text), advice_sha256: typeof cp.advice === 'string' && cp.advice ? digest(cp.advice) : null,
        ci_sha256: digest(json(observation)), failed_ids_sha256: digest(json(failed.map(row => row.id))),
      }, consultations, state: 'WAIT_INDEPENDENT_TEACHER_REVIEW', at }));
  }
  return failed;
}

// Store in the existing mentor ledger, with validation:false and a distinct
// kind. Neither trainingBundle nor trusted experience recall may admit it.
// INSERT OR IGNORE prevents duplicates after restart/concurrent observations.
export async function persistMimoFeedback(env, receipt, { initialize = null } = {}) {
  if (!mimoFeedbackEnabled(env) || !receipt) return { status: 'SKIPPED', recorded: false };
  if (!env.DB?.prepare || !/^mimo-feedback:[a-f0-9]{64}$/.test(receipt.id)
      || receipt.schema !== 'mel.mimo-feedback/v1' || receipt.training_authorized !== false
      || receipt.validation?.validated !== false) return { status: 'MIMO_FEEDBACK_INVALID', recorded: false };
  try {
    // The main schema owns the ledger. Runtime capture must not migrate D1.
    if (initialize) await initialize();
    const result = await env.DB.prepare(`INSERT OR IGNORE INTO mentor_lessons
      (id,job_id,goal,kind,lesson,evidence_json,outcome,score,tags_json,created_at)
      VALUES(?,?,?,?,?,?,?,?,?,?)`).bind(receipt.id, receipt.source_ref?.job_id || null,
      'MiMo feedback pending verification', MIMO_FEEDBACK_KIND,
      'Observation only. Resolve and independently review before training.',
      json(receipt), 'PENDING', 0, json(['mimo', 'feedback', 'unvalidated']), receipt.created_at).run();
    const recorded = Number(result?.meta?.changes) === 1;
    return { status: recorded ? 'MIMO_FEEDBACK_RECORDED' : 'MIMO_FEEDBACK_DUPLICATE', recorded };
  } catch {
    return { status: 'MIMO_FEEDBACK_STORAGE_UNAVAILABLE', recorded: false };
  }
}

export async function captureMimoMax3Feedback(env, job, options = {}) {
  if (!mimoFeedbackEnabled(env)) return [];
  const receipts = buildMimoMax3Feedback(job);
  const results = [];
  for (const receipt of receipts) results.push(await persistMimoFeedback(env, receipt, options));
  return results;
}

// Read only the allowlisted queue metadata. The archive (not this endpoint)
// owns the actual messages, and no response text or credentials can be returned.
export async function readMimoFeedbackQueue(env, { limit = 50, after = '' } = {}) {
  const cursor = typeof after === 'string' && /^([1-9][0-9]{0,15})\.([0-9a-f]{64})$/.exec(after);
  if (after !== '' && (!cursor || !Number.isSafeInteger(Number(cursor[1]))))
    return { status:'MIMO_FEEDBACK_CURSOR_INVALID', records:[] };
  if (!env.DB?.prepare) return { status: 'MIMO_FEEDBACK_STORAGE_UNAVAILABLE', records: [] };
  try {
    // A GET must never run migrations. An absent ledger is unavailable.
    const count = await env.DB.prepare('SELECT COUNT(*) AS n FROM mentor_lessons WHERE kind=?')
      .bind(MIMO_FEEDBACK_KIND).first();
    const safeLimit = Math.max(1, Math.min(100, Number.isSafeInteger(limit) ? limit : 50));
    // Seek on both sort keys. Newer inserts cannot shift an offset, and an
    // invalid evidence row at the page boundary must not trap the reviewer.
    const seek = cursor ? ' AND (created_at,id) < (?,?)' : '';
    const params = cursor ? [Number(cursor[1]),'mimo-feedback:'+cursor[2]] : [];
    const data = await env.DB.prepare('SELECT id,evidence_json,created_at FROM mentor_lessons WHERE kind=?'+seek+' ORDER BY created_at DESC,id DESC LIMIT ?')
      .bind(MIMO_FEEDBACK_KIND,...params,safeLimit+1).all();
    const page = (data.results || []).slice(0,safeLimit);
    const last = page.at(-1);
    let next_cursor = null;
    if (data.results?.length > safeLimit) {
      if (!Number.isSafeInteger(last.created_at) || last.created_at <= 0 || !/^mimo-feedback:[a-f0-9]{64}$/.test(last.id))
        return { status:'MIMO_FEEDBACK_STORAGE_UNAVAILABLE', records:[] };
      next_cursor = last.created_at+'.'+last.id.slice('mimo-feedback:'.length);
    }
    const records = page.flatMap(row => {
      try {
        const d = JSON.parse(row.evidence_json);
        if (d.schema !== 'mel.mimo-feedback/v1' || d.id !== row.id ||
            !/^mimo-feedback:[a-f0-9]{64}$/.test(d.id) ||
            !['CHAT','GPT_ADVICE','MAX3','MAX3_CORRECTION_CANDIDATE'].includes(d.source) ||
            !['WAIT_OWNER_COST_REPORT','WAIT_VERIFIED_CORRECTION','WAIT_INDEPENDENT_TEACHER_REVIEW'].includes(d.state)) return [];
        const pointers = Object.fromEntries(['conversation_id','request_id','consultation_id','job_id','command_id','coder_command_id']
          .map(k => [k,ref(d.source_ref?.[k])]).filter(([,v])=>v));
        if (GIT_SHA.test(d.source_ref?.commit_sha || '')) pointers.commit_sha=d.source_ref.commit_sha;
        if (Number.isSafeInteger(d.source_ref?.attempt) && d.source_ref.attempt>=1 && d.source_ref.attempt<=4)
          pointers.attempt=d.source_ref.attempt;
        return [{ id:d.id, source:d.source, source_ref:pointers, state:d.state,
          evidence_sha256:digest(row.evidence_json),
          reasons:(Array.isArray(d.reasons)?d.reasons:[]).map(code).filter(Boolean).slice(0,24),
          created_at:timestamp(row.created_at), private_data:d.private_data===true, training_authorized:false }];
      } catch { return []; }
    });
    return { status:'MIMO_FEEDBACK_QUEUE', total:Number(count?.n || 0), records, next_cursor,
      active_training:false, activation_authorized:false };
  } catch { return {status:'MIMO_FEEDBACK_STORAGE_UNAVAILABLE',records:[]}; }
}

// This policy is intentionally independent of mission admission. An unresolved
// or paid task never prevents other approved tasks from completing. A daily
// GPU cadence is eligibility, not permission to promote or spend money.
export function decideMimoKaggleCycle({ bundle, priorRun, now = Date.now(),
  minNewExamples = 20, intervalMs = 86_400_000, gpuQuotaVerified = false,
  ownerEnabled = false, activeRun = false, stop = false } = {}) {
  const hold = reason => ({ status: reason, dispatch: false, platform: 'KAGGLE',
    activation_authorized: false, zero_cost_only: true });
  if (stop || !ownerEnabled) return hold('MIMO_KAGGLE_DISABLED');
  if (activeRun) return hold('MIMO_KAGGLE_RUN_ACTIVE');
  if (!gpuQuotaVerified) return hold('MIMO_KAGGLE_QUOTA_UNVERIFIED');
  if (!bundle || bundle.status !== 'INDEPENDENTLY_REVIEWED_PRIVATE_BUNDLE'
      || bundle.independent_review_verified !== true || bundle.private_export_authorized !== true
      || bundle.holdout_separate !== true || bundle.training_authorized !== true
      || bundle.zero_cost_only !== true || bundle.platform !== 'KAGGLE'
      || !HASH.test(bundle.manifest_sha256 || '') || !HASH.test(bundle.dataset_sha256 || '')
      || !HASH.test(bundle.eval_dataset_sha256 || '') || !HASH.test(bundle.holdout_sha256 || '')
      || new Set([bundle.dataset_sha256, bundle.eval_dataset_sha256, bundle.holdout_sha256]).size !== 3
      || !/^[a-zA-Z0-9_-]+\/[a-zA-Z0-9_-]+$/.test(bundle.dataset_slug || '')
      || !Number.isSafeInteger(bundle.dataset_version) || bundle.dataset_version < 1
      || !Number.isSafeInteger(bundle.new_verified_examples) || bundle.new_verified_examples < 0)
    return hold('MIMO_KAGGLE_REVIEWED_BUNDLE_REQUIRED');
  if (!Number.isSafeInteger(minNewExamples) || minNewExamples < 1 || minNewExamples > 10_000 ||
      !Number.isSafeInteger(intervalMs) || intervalMs < 86_400_000 ||
      !Number.isSafeInteger(now) || now < 1) return hold('MIMO_KAGGLE_CADENCE_INVALID');
  if (priorRun?.manifest_sha256 === bundle.manifest_sha256) return hold('MIMO_KAGGLE_BUNDLE_ALREADY_USED');
  if (priorRun && (!Number.isSafeInteger(priorRun.started_at) || priorRun.started_at <= 0 ||
      now - priorRun.started_at < intervalMs)) return hold('MIMO_KAGGLE_DAILY_INTERVAL');
  if (bundle.new_verified_examples < minNewExamples) return hold('MIMO_KAGGLE_NOT_ENOUGH_NEW_EXAMPLES');
  return { ...hold('MIMO_KAGGLE_CYCLE_ELIGIBLE'), dispatch: true,
    dataset_slug: bundle.dataset_slug, dataset_version: bundle.dataset_version,
    manifest_sha256: bundle.manifest_sha256, dataset_sha256: bundle.dataset_sha256,
    eval_dataset_sha256: bundle.eval_dataset_sha256, holdout_sha256: bundle.holdout_sha256 };
}
