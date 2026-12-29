import { assertActiveWorkersAIModel } from '../models/workers-ai-retirements.js';
// Hard daily Workers AI budget. The account is on Workers Paid, where neurons
// beyond the 10,000/day free allocation are billed instead of refused
// (≈ $70 in October 2026). Every env.AI.run() goes through this meter: once the
// day's estimated neurons reach the cap, calls are refused until 00:00 UTC,
// when Cloudflare resets the free allocation. Unreadable budget = refused.
// Text the owner's PC can answer is not metered. The PC does not replace MEL.

import { pcCanHandle } from '../models/pc-neuron-policy.js';
import { requiresLocalInference, denyRemoteInference } from './inference-policy.js';
import {admitTrackedLegacyCall,closeTrackedLegacyCall} from './neuron-cutover.js';
import {workersAiRuntimeZeroCostProvenance} from './workers-ai-zero-cost-proof.js';
import {ZeroEuroGovernor} from './zero-euro-governor.js';

export const DEFAULT_DAILY_NEURON_CAP = 9000;
// Background work (crons: MAX, mentor, watches) may only use this share of the
// day, so the owner's chat still answers once autonomy has spent its part
// (55 chat calls refused on 25/10).
export const BACKGROUND_NEURON_SHARE = 0.6;

// Neurons per million tokens [input, output], from Cloudflare Workers AI
// pricing. Unknown text models use the most expensive known rates.
const TEXT_RATES = {
  '@cf/openai/gpt-oss-120b': [31818, 68182],
  '@cf/openai/gpt-oss-20b': [18182, 27273],
  '@cf/meta/llama-3.3-70b-instruct-fp8-fast': [26668, 204805],
  '@cf/qwen/qwen2.5-coder-32b-instruct': [60000, 90909],
  '@cf/meta/llama-3.1-8b-instruct-fast': [4119, 34868],
  '@cf/meta/llama-3.1-8b-instruct-fp8': [4119, 34868],
  // Official rates (developers.cloudflare.com/workers-ai/platform/pricing,
  // 26/10). Missing them charged MEL's main chat model at the unknown-model
  // ceiling, ~6x its price: the cap was reached after ~20 calls a day.
  '@cf/zai-org/glm-4.7-flash': [5500, 36400],
  '@cf/google/gemma-4-26b-a4b-it': [9091, 27273],
  '@cf/nvidia/nemotron-3-120b-a12b': [45455, 136364],
};
const UNKNOWN_TEXT_RATE = [60000, 204805];
// Per call, for models not priced per token (images, speech, embeddings).
const IMAGE_RESERVE = 2000;
const VISION_MODEL = '@cf/moondream/moondream3.1-9B-A2B';
const FLAT_RATES = [
  [/flux|stable-diffusion|dreamshaper|lucid|phoenix|image/i, IMAGE_RESERVE],
  [/whisper|melotts|aura|tts|speech|deepgram/i, 500],
  [/bge|embed|reranker/i, 50],
];

const utcDay = now => new Date(now).toISOString().slice(0, 10);
const chars = value => (typeof value === 'string' ? value.length : JSON.stringify(value ?? '').length);

// Strict provider-reported text usage. No character fallback, no coercion,
// no unknown-model tariff. Shared by the historical meter and MAX2.
// This measures reported usage, not an independent Cloudflare billing receipt.
export function measureTextNeurons(model, usage) {
  if (typeof model !== 'string' || !Object.hasOwn(TEXT_RATES, model)
      || !usage || typeof usage !== 'object' || Array.isArray(usage)) return null;
  const input = usage.prompt_tokens, output = usage.completion_tokens;
  if (!Number.isSafeInteger(input) || input <= 0 || !Number.isSafeInteger(output) || output < 0
      || !Number.isSafeInteger(input + output)
      || (usage.total_tokens !== undefined && usage.total_tokens !== input + output)) return null;
  const [rateIn, rateOut] = TEXT_RATES[model];
  const spent = (input * rateIn + output * rateOut) / 1e6;
  return Number.isFinite(spent) && spent > 0 && spent <= Number.MAX_SAFE_INTEGER ? spent : null;
}

function measureVisionNeurons(output) {
  const metrics = output?.metrics ?? output?.result?.metrics;
  if (!Number.isSafeInteger(metrics?.input_tokens) || metrics.input_tokens <= 0 ||
      !Number.isSafeInteger(metrics.output_tokens) || metrics.output_tokens < 0) return null;
  return (metrics.input_tokens * 27273 + metrics.output_tokens * 90909) / 1e6;
}

export function estimateNeurons(model, inputs = {}, output) {
  const id = String(model || '');
  const flat = FLAT_RATES.find(([pattern]) => pattern.test(id));
  if (flat && !TEXT_RATES[id]) return flat[1];
  if (id === VISION_MODEL) {
    // Reuse the image allowance until the adapter reports usage. Encoded
    // image bytes are not prompt tokens and can dwarf an entire day's quota.
    return measureVisionNeurons(output) ?? IMAGE_RESERVE;
  }
  const [rateIn, rateOut] = TEXT_RATES[id] || UNKNOWN_TEXT_RATE;
  const usage = output && typeof output === 'object' && !(output instanceof ReadableStream) ? output.usage : null;
  const measured = measureTextNeurons(id, usage);
  if (measured !== null) return measured;
  const promptTokens = Number(usage?.prompt_tokens) || Math.ceil(chars(inputs?.messages ?? inputs?.prompt ?? inputs?.input ?? inputs) / 4);
  // Streams carry no usage: charge the requested ceiling.
  const completionTokens = Number(usage?.completion_tokens)
    || (output && typeof output === 'object' && !(output instanceof ReadableStream)
      ? Math.ceil(chars(output.response ?? output.output ?? output) / 4)
      : Number(inputs?.max_tokens) || 1024);
  return (promptTokens * rateIn + completionTokens * rateOut) / 1e6;
}

const schemaReady = new WeakMap();
async function ensureSchema(db) {
  if (!schemaReady.has(db)) {
    schemaReady.set(db, db.prepare('CREATE TABLE IF NOT EXISTS mel_ai_neuron_budget (day TEXT PRIMARY KEY, neurons REAL NOT NULL DEFAULT 0, calls INTEGER NOT NULL DEFAULT 0, refused INTEGER NOT NULL DEFAULT 0)').run()
      .catch(error => { schemaReady.delete(db); throw error; }));
  }
  return schemaReady.get(db);
}

// Owner-granted reserve (26/10: "deux jours de neurones, exceptionnellement",
// to develop MEL). Used only once the daily cap is reached, consumed by the
// estimated cost of each call, and gone at expiry. Beyond the free allocation
// these neurons are billed: the grant itself is the owner's authorization.
const bonusReady = new WeakMap();
function ensureBonusSchema(db) {
  if (!bonusReady.has(db)) {
    bonusReady.set(db, db.prepare('CREATE TABLE IF NOT EXISTS mel_ai_neuron_bonus (id TEXT PRIMARY KEY, granted REAL NOT NULL, remaining REAL NOT NULL, expires_at INTEGER NOT NULL, reason TEXT)').run()
      .catch(error => { bonusReady.delete(db); throw error; }));
  }
  return bonusReady.get(db);
}

export async function readNeuronBonus(db, { now = Date.now() } = {}) {
  try {
    await ensureBonusSchema(db);
    const row = await db.prepare('SELECT id, remaining FROM mel_ai_neuron_bonus WHERE remaining > 0 AND expires_at > ? ORDER BY expires_at LIMIT 1').bind(now).first();
    return row ? { id: row.id, remaining: Number(row.remaining) } : null;
  } catch { return null; }
}

export async function readNeuronBonusTotal(db, { now = Date.now() } = {}) {
  await ensureBonusSchema(db);
  const row = await db.prepare(
    'SELECT COALESCE(SUM(remaining), 0) AS total FROM mel_ai_neuron_bonus WHERE remaining > 0 AND expires_at > ?'
  ).bind(now).first();
  return Math.max(0, Number(row?.total || 0));
}

export async function grantNeuronBonus(db, { id, neurons, expiresAt, reason = '' }) {
  await ensureBonusSchema(db);
  await db.prepare('INSERT OR IGNORE INTO mel_ai_neuron_bonus (id, granted, remaining, expires_at, reason) VALUES (?, ?, ?, ?, ?)')
    .bind(String(id), Number(neurons), Number(neurons), Number(expiresAt), String(reason).slice(0, 300)).run();
}

function budgetError(code, detail) {
  return Object.assign(new Error(`${code}${detail ? ':' + detail : ''}`), { code, status: 429 });
}

export async function readNeuronBudget(db, { now = Date.now(), cap = DEFAULT_DAILY_NEURON_CAP } = {}) {
  await ensureSchema(db);
  const day = utcDay(now);
  const row = await db.prepare('SELECT neurons, calls, refused FROM mel_ai_neuron_budget WHERE day = ?').bind(day).first();
  return { day, cap, neurons: Number(row?.neurons || 0), calls: Number(row?.calls || 0), refused: Number(row?.refused || 0) };
}

// Background work must stop before its share is spent, not fail: a Council
// left without answers marked missions FAILED (25/10).
export async function backgroundNeuronBudgetExhausted(env, { now = Date.now() } = {}) {
  if (!env?.DB) return false;
  const dayCap = Number(env.MEL_AI_DAILY_NEURON_CAP) > 0 ? Number(env.MEL_AI_DAILY_NEURON_CAP) : DEFAULT_DAILY_NEURON_CAP;
  try {
    const budget = await readNeuronBudget(env.DB, { now, cap: dayCap });
    return budget.neurons >= Math.floor(dayCap * BACKGROUND_NEURON_SHARE);
  } catch { return true; }
}

async function answerOnPc(env, inputs) {
  const { runLocalPcModel } = await import('../models/local-pc-model.js');
  const local = await runLocalPcModel({ env, messages: inputs.messages });
  if (!local?.ok || !String(local.text || '').trim()) return null;
  return { response: local.text, model: local.model || 'pc:qwen3:8b', local: true, provider: 'local-pc' };
}

// Production LEGACY mode. The admission decision and the provisional debit
// must be one D1 transaction, even when several Workers observed the same
// balance. This limit is on estimated usage, not a Cloudflare invoice.
async function refuseBudget(db, budget) {
  await db.prepare(`INSERT INTO mel_ai_neuron_budget(day, refused) VALUES(?, 1)
    ON CONFLICT(day) DO UPDATE SET refused = refused + 1`).bind(budget.day).run().catch(() => null);
  throw budgetError('WORKERS_AI_DAILY_NEURON_BUDGET_EXHAUSTED', `${Math.round(budget.neurons)}/${budget.cap}`);
}

async function reserveLegacyEstimate(db, budget, bonus, amount, time) {
  const { day, cap } = budget;
  const unavailable = () => budgetError('WORKERS_AI_NEURON_BUDGET_UNAVAILABLE');
  if (!Number.isFinite(amount) || amount <= 0 || !Number.isFinite(cap) || utcDay(time) !== day) throw unavailable();
  let writes;
  try {
    if (!bonus) {
      writes = [await db.prepare(`INSERT INTO mel_ai_neuron_budget(day, neurons, calls)
        SELECT ?, ?, 1 WHERE ? <= ?
        ON CONFLICT(day) DO UPDATE SET neurons = neurons + excluded.neurons, calls = calls + 1
        WHERE neurons >= 0 AND neurons + excluded.neurons <= ?`).bind(day, amount, amount, cap, cap).run()];
    } else {
      // Both predicates are evaluated inside a single D1 batch. Matching
      // the grant and the exhausted day again prevents a stale grant read
      // or a concurrent refund from authorizing use of the owner's reserve.
      writes = await db.batch([
        db.prepare(`UPDATE mel_ai_neuron_budget SET neurons = neurons + ?, calls = calls + 1
          WHERE day = ? AND neurons >= ? AND EXISTS (SELECT 1 FROM mel_ai_neuron_bonus
          WHERE id = ? AND expires_at > ? AND remaining >= ?)`).bind(amount, day, cap, bonus.id, time, amount),
        db.prepare(`UPDATE mel_ai_neuron_bonus SET remaining = remaining - ?
          WHERE id = ? AND expires_at > ? AND remaining >= ? AND EXISTS (SELECT 1 FROM mel_ai_neuron_budget
          WHERE day = ? AND neurons >= ?)`).bind(amount, bonus.id, time, amount, day, cap),
      ]);
    }
  } catch { throw unavailable(); }
  if (!Array.isArray(writes) || writes.length !== (bonus ? 2 : 1)
      || writes.some(r => r?.success !== true || ![0, 1].includes(r?.meta?.changes))) throw unavailable();
  if (writes.every(r => r.meta.changes === 0)) return refuseBudget(db, budget);
  if (!writes.every(r => r.meta.changes === 1)) throw unavailable();
}

async function settleLegacyEstimate(db, day, bonus, reserved, spent, notSent = false) {
  if (!notSent && spent === reserved) return;
  // No retry on an ambiguous acknowledgement. A failed transaction leaves
  // the original estimate in place. Never overwrite another request's usage.
  try {
    if (!Number.isFinite(spent) || spent < 0) throw Error('INVALID_USAGE');
    const daily = db.prepare(`UPDATE mel_ai_neuron_budget
      SET neurons = max(0, neurons - ?) + ?, calls = calls - ? WHERE day = ?`)
      .bind(reserved, spent, notSent ? 1 : 0, day);
    const writes = bonus ? await db.batch([
      daily,
      db.prepare(`UPDATE mel_ai_neuron_bonus SET remaining = min(granted, max(0, remaining + ? - ?))
        WHERE id = ?`).bind(reserved, spent, bonus.id)
    ]) : [await daily.run()];
    if (writes.length !== (bonus ? 2 : 1) || writes.some(r => r?.success !== true || r?.meta?.changes !== 1))
      throw Error('UNCONFIRMED');
  } catch { throw budgetError('WORKERS_AI_METER_SETTLEMENT_UNCONFIRMED'); }
}

export function withNeuronBudget(env, { now = () => Date.now(), background = false, localRun = answerOnPc, trackedCutoverSha = null, untrackedAdmission = null } = {}) {
  const ai = env?.AI;
  if (requiresLocalInference(env)) {
    // Drop both cloud handles before consulting the local queue. A missing
    // database, pre-existing meter or failed PC must never restore a raw AI.
    const localEnv = { ...env, AI:undefined, MEL_CLOUD_AI:undefined };
    if (!ai) return localEnv;
    const run = async (model, inputs = {}, options) => {
      options?.signal?.throwIfAborted();
      assertActiveWorkersAIModel(model);
      if (!pcCanHandle(model, inputs)) denyRemoteInference();
      const result = await localRun(localEnv, inputs);
      options?.signal?.throwIfAborted();
      if (result?.local === false || (result?.provider && result.provider !== 'local-pc')
        || typeof result?.response !== 'string' || !result.response.trim()) {
        const code = 'LOCAL_MODEL_UNAVAILABLE';
        throw Object.assign(new Error(code), { code, status:503 });
      }
      return { ...result, local:true, provider:'local-pc' };
    };
    return { ...localEnv, AI:{ __melLocalPc:true, run } };
  }
  if (!ai || ai.__melNeuronBudget || !env?.DB) return env;
  const db = env.DB;
  const dayCap = Number(env.MEL_AI_DAILY_NEURON_CAP) > 0 ? Number(env.MEL_AI_DAILY_NEURON_CAP) : DEFAULT_DAILY_NEURON_CAP;
  const cap = background ? Math.floor(dayCap * BACKGROUND_NEURON_SHARE) : dayCap;
  const run = async (model, inputs, options) => {
    assertActiveWorkersAIModel(model);
    const signal = options?.signal;
    signal?.throwIfAborted();
    // neuron_reserve is MEL-internal: realtime voice requests must not start
    // 210-second PC inference jobs. Strip this marker before calling Cloudflare.
    const requestInputs = inputs?.neuron_reserve === true
      ? (({ neuron_reserve, ...providerInput }) => providerInput)(inputs)
      : inputs;
    if (pcCanHandle(model, inputs)) {
      const local = await localRun(env, inputs).catch(() => null);
      signal?.throwIfAborted();
      if (local?.response) return local;
    }
    let budget;
    try { budget = await readNeuronBudget(db, { now: now(), cap }); }
    catch { throw budgetError('WORKERS_AI_NEURON_BUDGET_UNAVAILABLE'); }
    signal?.throwIfAborted();
    const bonus = budget.neurons >= cap ? await readNeuronBonus(db, { now: now() }) : null;
    signal?.throwIfAborted();
    if (budget.neurons >= cap && !bonus) return refuseBudget(db, budget);
    signal?.throwIfAborted();
    // Staged deployment option, not enabled by current production entrypoint.
    // A durable OPEN receipt precedes every tracked cloud invocation.
    let trackedId = null;
    if (trackedCutoverSha !== null) {
      // Paid/bonus paths are not part of the opt-in drain contract.
      if (bonus) throw budgetError('WORKERS_AI_METER_CUTOVER_BONUS_UNSUPPORTED');
      trackedId = crypto.randomUUID();
      const permit = await admitTrackedLegacyCall(db, { workerSha: trackedCutoverSha, id: trackedId, now: now(), day: budget.day, cap });
      if (permit.kind !== 'COMMITTED') throw budgetError('WORKERS_AI_METER_CUTOVER_BLOCKED');
      if (signal?.aborted) {
        await closeTrackedLegacyCall(db, { workerSha: trackedCutoverSha, id: trackedId, now: now(), state: 'NOT_SENT' });
        signal.throwIfAborted();
      }
    }
    // Admission refusal must occur outside the accounting finally block.
    // Local routing has already completed; no provider call has been made.
    if (!trackedId && untrackedAdmission !== null) {
      const proof = await untrackedAdmission(db);
      if (proof?.kind !== 'OBSERVED_LEGACY_ALLOWED') throw budgetError(proof?.code || 'METER_UNTRACKED_STATE_UNAVAILABLE');
      signal?.throwIfAborted();
    }
    let reserved = 0;
    if (!trackedId) {
      reserved = estimateNeurons(model, requestInputs);
      await reserveLegacyEstimate(db, budget, bonus, reserved, now());
      if (signal?.aborted || utcDay(now()) !== budget.day) {
        await settleLegacyEstimate(db, budget.day, bonus, reserved, 0, true);
        signal?.throwIfAborted();
        throw budgetError('WORKERS_AI_NEURON_BUDGET_UNAVAILABLE');
      }
    }
    let output;
    try { output = await ai.run(model, requestInputs, options); }
    finally {
      const spent = estimateNeurons(model, requestInputs, output);
      if (trackedId) {
        const measured = output ? measureTextNeurons(model, output.usage) : null;
        const state = measured !== null ? 'ACCOUNTED' : 'UNRESOLVED';
        const settled = await closeTrackedLegacyCall(db, { workerSha: trackedCutoverSha, id: trackedId, now: now(), state, spent });
        if (output && !['COMMITTED','OBSERVED'].includes(settled.kind)) throw budgetError('WORKERS_AI_METER_SETTLEMENT_UNCONFIRMED');
      } else {
        // Only well-formed reported usage can credit a provisional debit.
        const measured = model === VISION_MODEL ? measureVisionNeurons(output) : measureTextNeurons(model, output?.usage);
        await settleLegacyEstimate(db, budget.day, bonus, reserved, measured ?? Math.max(reserved, spent));
      }
    }
    return output;
  };
  // Dormant, internal MAX2 entrypoint. Uses the same D1 tracked receipt,
  // accounting trigger and background cap as ordinary MEL. No fallback,
  // bonus, second meter or public API. Only a fenced caller may supply the
  // durable result journal. An ambiguous call leaves OPEN and blocks replay.
  const runMax2Tracked = async (model, inputs, contract = {}) => {
    assertActiveWorkersAIModel(model);
    const {receiptId, reservedNeurons, verifyFence, journalResult, signal} = contract;
    if (!background || !trackedCutoverSha ||
        typeof receiptId !== 'string' || !/^max2-[a-f0-9]{64}$/.test(receiptId) ||
        !Number.isSafeInteger(reservedNeurons) || reservedNeurons <= 0 ||
        !Object.hasOwn(TEXT_RATES, model) ||
        typeof verifyFence !== 'function' || typeof journalResult !== 'function')
      throw budgetError('MAX2_TRACKED_CONTRACT_INVALID');
    // Keep the accepted request narrow; no local substitution, LoRA,
    // streaming, or options that can increase the requested output bound.
    if (!inputs || !Array.isArray(inputs.messages) || !inputs.messages.length ||
        inputs.messages.length > 32 ||
        !inputs.messages.every(m => m && ['system','user','assistant'].includes(m.role) &&
          typeof m.content === 'string' && m.content.length > 0 &&
          Object.keys(m).every(k => ['role','content'].includes(k))) ||
        inputs.messages.reduce((n,m)=>n+m.content.length,0)>64000 ||
        !Number.isSafeInteger(inputs.max_tokens) || inputs.max_tokens < 1 ||
        inputs.max_tokens > 8192 || Object.keys(inputs).some(k=>!['messages','max_tokens'].includes(k)))
      throw budgetError('MAX2_TRACKED_INPUT_INVALID');
    const payload = structuredClone(inputs);
    const fence = async () => {
      signal?.throwIfAborted();
      if (await verifyFence() !== true) throw budgetError('MAX2_TRACKED_FENCE_LOST');
      signal?.throwIfAborted();
    };
    const assertZeroEuro = () => {
      // Only a fresh deployment-controlled proof for this exact model is
      // accepted. No registry label, test flag, or caller cost override.
      const id = 'workers-ai:' + model;
      const costProvenance = workersAiRuntimeZeroCostProvenance(env,{adapterId:id,modelId:model,now:now()});
      new ZeroEuroGovernor().assertAllowed({id,providerId:'workers-ai',modelId:model,estimatedCost:0,costProvenance});
    };
    await fence();
    assertZeroEuro();
    const day = utcDay(now());
    // Strict headroom check in the existing atomic admission SQL. The
    // reserved bound is a plan input, not a proof of provider billing.
    const admissionCap = cap - reservedNeurons;
    if (!Number.isSafeInteger(admissionCap) || admissionCap <= 0)
      throw budgetError('MAX2_TRACKED_HEADROOM_EXHAUSTED');
    const permit = await admitTrackedLegacyCall(db,{workerSha:trackedCutoverSha,
      id:receiptId,now:now(),day,cap:admissionCap});
    if (permit.kind !== 'COMMITTED') throw budgetError('MAX2_TRACKED_ADMISSION_DENIED');
    try { await fence(); assertZeroEuro(); }
    catch (error) {
      await closeTrackedLegacyCall(db,{workerSha:trackedCutoverSha,id:receiptId,now:now(),state:'NOT_SENT'});
      throw error;
    }
    // Never retry on thrown/aborted transport: execution may have occurred.
    const output = await ai.run(model,payload,signal ? {signal} : undefined);
    const spent = measureTextNeurons(model,output?.usage);
    if (spent === null || output?.local === true || output?.provider === 'local-pc')
      throw budgetError('MAX2_TRACKED_USAGE_UNVERIFIED');
    // Journal the observed result before settling the exact existing receipt.
    // The caller must implement an acknowledged durable write, not a log.
    if (await journalResult({receiptId,workerSha:trackedCutoverSha,day,model,
      output:structuredClone(output),measuredNeurons:spent}) !== true)
      throw budgetError('MAX2_TRACKED_JOURNAL_UNCONFIRMED');
    const settled = await closeTrackedLegacyCall(db,{workerSha:trackedCutoverSha,
      id:receiptId,now:now(),state:'ACCOUNTED',spent});
    if (!['COMMITTED','OBSERVED'].includes(settled.kind))
      throw budgetError('MAX2_TRACKED_SETTLEMENT_UNCONFIRMED');
    // Account actual observed use even if the estimate was insufficient.
    // Never claim that a bound supplied by a caller is a provider guarantee.
    if (spent > reservedNeurons) throw budgetError('MAX2_TRACKED_BOUND_EXCEEDED');
    await fence();
    return {output,receiptId,workerSha:trackedCutoverSha,day,measuredNeurons:spent};
  };
  const metered = new Proxy(ai, {
    get(target, prop) {
      if (prop === 'run') return run;
      if (prop === 'runMax2Tracked') return background && trackedCutoverSha ? runMax2Tracked : undefined;
      if (prop === '__melNeuronBudget') return true;
      if (prop === '__melTrackedCutover') return trackedCutoverSha !== null;
      const value = Reflect.get(target, prop);
      return typeof value === 'function' ? value.bind(target) : value;
    },
  });
  return { ...env, AI: metered };
}
