import { assertLegacyLoraTrainingProfile } from './lora-training-profile.js';
import { createLearningEngine } from './learning-engine.js';
import { aggregateBenchmarkScore, benchmarkCaseRecord, textFingerprint, MEL_LEARNING_BENCHMARK_CASES, runLearningBenchmark, scoreBenchmarkResponse } from './benchmark-suite.js';
import { extractModelText } from '../models/ModelRouter.js';
import { standardRegistry } from '../models/ModelRegistry.js';
import { CANONICAL_LEARNING_BENCHMARK_SUITE, benchmarkSuiteFingerprint } from '../evaluation/benchmarks.js';
import { assertAdapterApprovalForArtifact, assertAdapterArtifactForPlan, assertLoraPromotionGuard } from './lora-plan.js';
import { compareLoraImpact, runLoraImpactBenchmark } from './lora-impact-benchmark.js';

export const DEFAULT_OPERATOR_BENCHMARK_MODEL = '@cf/zai-org/glm-4.7-flash';

function cleanModelId(value, fallback) {
  const model = String(value || '').trim();
  return model || fallback;
}

function cleanQuality(value, fallback = 0.65) {
  const number = Number(value);
  if (!Number.isFinite(number)) return fallback;
  return Math.max(0, Math.min(1, number));
}

// A diagnostic benchmark may intentionally use fewer concurrent requests to
// distinguish provider saturation from a genuinely poor adapter. The two
// baseline/candidate streams still run in parallel, so effective peak is 2x.
export function resolveOperatorLoraBenchmarkConcurrency(value) {
  if (value === undefined || value === null || value === '') return 4;
  const n = Number(value);
  if (!Number.isInteger(n) || n < 1 || n > 4) {
    const error = new Error('LORA_BENCHMARK_CONCURRENCY_INVALID');
    error.code = 'LORA_BENCHMARK_CONCURRENCY_INVALID';
    throw error;
  }
  return n;
}

// Default benchmarking remains parallel. Explicit diagnostic mode runs the
// same baseline/candidate workload serially, including the impact pair.
// This changes only scheduling: not prompts, scoring, LoRA activation or retries.
export async function runLoraBenchmarkPair(tasks, serial = false) {
  if (!Array.isArray(tasks) || tasks.length !== 2 || tasks.some(task => typeof task !== 'function')) {
    const error = new Error('LORA_BENCHMARK_PAIR_INVALID');
    error.code = 'LORA_BENCHMARK_PAIR_INVALID';
    throw error;
  }
  if (serial === true) return [await tasks[0](), await tasks[1]()];
  return Promise.all(tasks.map(task => task()));
}

function benchmarkModel(env = {}) {
  const modelId = cleanModelId(env.MEL_BENCHMARK_MODEL, DEFAULT_OPERATOR_BENCHMARK_MODEL);
  const model = standardRegistry.get(modelId);
  if (!model || model.enabled === false || model.cost === null || model.cost === undefined || Number(model.cost) !== 0) {
    const error = new Error('benchmark_model_not_verified_zero_cost');
    error.code = 'BENCHMARK_MODEL_NOT_VERIFIED_ZERO_COST';
    error.model_id = modelId;
    throw error;
  }
  return modelId;
}

function benchmarkSourceSha(env = {}, options = {}) {
  const compiled = typeof MEL_DEPLOYED_GIT_SHA !== 'undefined' ? String(MEL_DEPLOYED_GIT_SHA || '') : '';
  return String(
    options.source_sha
      || compiled
      || env.MEL_DEPLOYED_GIT_SHA
      || env.MEL_SOURCE_SHA
      || env.CF_PAGES_COMMIT_SHA
      || 'unknown'
  ).trim() || 'unknown';
}

// Workers AI may deliver a JSON-only completion as a structured object
// instead of a string. It is still evidence, but only if it has fields and
// serializes safely. Never turn null, arrays or empty objects into an answer.
export function extractOperatorBenchmarkText(result, extractText = extractModelText) {
  const value = extractText(result);
  if (typeof value === 'string' && value.trim()) return value.trim();
  // Structured benchmark evidence is deliberately separate from chat text.
  // The shared model extractor rejects objects; this benchmark adapter alone
  // may serialize a non-empty JSON response for the scoring engine.
  const structured = value && typeof value === 'object' ? value : result?.response;
  if (structured && typeof structured === 'object' && !Array.isArray(structured) && Object.keys(structured).length) {
    try {
      const text = JSON.stringify(structured);
      if (text && text.length <= 16384) return text;
    } catch {
      // Circular or otherwise unserializable responses are not proof.
    }
  }
  const error = new Error('empty_benchmark_response');
  // Classify the envelope without logging prompt, completion, tokens or provider data.
  const shape = result === null || result === undefined ? 'absent'
    : typeof result === 'string' ? 'blank-string'
    : Array.isArray(result) ? 'array'
    : typeof result !== 'object' ? 'scalar'
    : Object.prototype.hasOwnProperty.call(result, 'response') ? 'response-empty-or-invalid'
    : Object.prototype.hasOwnProperty.call(result, 'choices') ? 'choices-empty-or-invalid'
    : Object.prototype.hasOwnProperty.call(result, 'text') ? 'text-empty-or-invalid'
    : 'unknown-object';
  error.benchmark_response_shape = shape;
  error.code = 'EMPTY_BENCHMARK_RESPONSE';
  throw error;
}

function benchmarkResponder(ai, modelId, extractText, { lora = null, timeout_ms = 45000 } = {}) {
  return async (prompt) => {
    const input = {
      messages: [
        {
          role: 'system',
          content: 'Tu es MEL en mode benchmark. Réponds directement à la consigne, sans commentaire sur le benchmark.',
        },
        { role: 'user', content: String(prompt || '') },
      ],
      temperature: 0,
      // glm-4.7-flash reasons before answering: 512 tokens were spent on
      // reasoning and every benchmark failed EMPTY_BENCHMARK_RESPONSE (25/10).
      max_tokens: 2048,
    };
    if (lora) input.lora = String(lora);
    let timer = null;
    const timeoutMs = Math.max(5000, Math.min(120000, Math.trunc(Number(timeout_ms) || 45000)));
    const timeout = new Promise((_, reject) => {
      timer = setTimeout(() => {
        const error = new Error('benchmark_inference_timeout');
        error.code = 'BENCHMARK_INFERENCE_TIMEOUT';
        reject(error);
      }, timeoutMs);
    });
    let result;
    try {
      result = await Promise.race([ai.run(modelId, input), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
    return extractOperatorBenchmarkText(result, extractText);
  };
}

export function createZeroCostBenchmarkEvaluator(env = {}, deps = {}) {
  const ai = deps.ai || env.AI;
  if (!ai || typeof ai.run !== 'function') {
    const error = new Error('ai_binding_unavailable');
    error.code = 'AI_BINDING_UNAVAILABLE';
    throw error;
  }

  const modelId = benchmarkModel(env);
  const extractText = deps.extractModelText || extractModelText;
  const respond = benchmarkResponder(ai, modelId, extractText);
  const casesById = new Map(MEL_LEARNING_BENCHMARK_CASES.map((row) => [String(row.id), row]));

  return {
    model_id: modelId,
    evaluator: async (testCase = {}) => {
      const fixture = casesById.get(String(testCase.id || ''));
      if (!fixture) {
        const error = new Error('benchmark_case_fixture_missing');
        error.code = 'BENCHMARK_CASE_FIXTURE_MISSING';
        error.case_id = String(testCase.id || '');
        throw error;
      }
      const response = await respond(fixture.prompt);
      const scored = scoreBenchmarkResponse(response, fixture.rubric);
      return {
        score: scored.score,
        repeated_error: String(testCase.domain || '') === 'taught_error_correction' && scored.score < 1,
        evidence: {
          model_id: modelId,
          case_id: fixture.id,
          checks: scored.checks,
        },
      };
    },
  };
}

export async function ensureZeroCostBenchmarkBaseline(env = {}, options = {}, deps = {}) {
  const createEngine = deps.createLearningEngine || createLearningEngine;
  const engine = createEngine(env);
  const suiteDigest = benchmarkSuiteFingerprint(CANONICAL_LEARNING_BENCHMARK_SUITE);
  const existing = typeof engine.benchmarks === 'function'
    ? await engine.benchmarks({ limit: 200 })
    : [];
  const baseline = (Array.isArray(existing) ? existing : []).find(
    (row) => row?.kind === 'baseline' && row?.metadata?.suite_digest === suiteDigest,
  );

  if (baseline) {
    return {
      status: 'EXISTS',
      created: false,
      score: Number.isFinite(Number(baseline.overall)) ? Number(baseline.overall) : null,
      cases: Number.isFinite(Number(baseline.cases)) ? Number(baseline.cases) : null,
      suite_digest: suiteDigest,
      model_id: baseline.model_id || null,
      source_sha: baseline.source_sha || null,
    };
  }

  const prepared = createZeroCostBenchmarkEvaluator(env, deps);
  const sourceSha = benchmarkSourceSha(env, options);
  const run = await engine.runCanonicalBenchmark({
    kind: 'baseline',
    evaluator: prepared.evaluator,
    model_id: prepared.model_id,
    source_sha: sourceSha,
    metadata: {
      trigger: String(options.trigger || 'scheduled-bootstrap'),
    },
  });

  return {
    status: run?.reused === true ? 'REUSED' : 'RAN',
    created: run?.reused !== true,
    score: Number.isFinite(Number(run?.score?.overall)) ? Number(run.score.overall) : null,
    cases: Number.isFinite(Number(run?.score?.cases)) ? Number(run.score.cases) : null,
    suite_digest: run?.suite_digest || suiteDigest,
    model_id: prepared.model_id,
    source_sha: sourceSha,
  };
}

export async function runOperatorBenchmark(env = {}, options = {}, deps = {}) {
  const ai = deps.ai || env.AI;
  if (!ai || typeof ai.run !== 'function') {
    const error = new Error('ai_binding_unavailable');
    error.code = 'AI_BINDING_UNAVAILABLE';
    throw error;
  }

  const createEngine = deps.createLearningEngine || createLearningEngine;
  const benchmarkRunner = deps.runLearningBenchmark || runLearningBenchmark;
  const extractText = deps.extractModelText || extractModelText;
  // The operator endpoint never accepts a request-selected model. Model choice
  // stays on the trusted server side and must be explicitly zero-cost in the
  // canonical registry before any Workers AI call is allowed.
  const modelId = benchmarkModel(env);
  const sourceSha = benchmarkSourceSha(env, options);

  const respond = benchmarkResponder(ai, modelId, extractText);
  const benchmark = await benchmarkRunner({
    measurementSource: deps.ai ? 'FIXTURE' : 'MODEL',
    modelId,
    sourceSha,
    metadata: {
      model_id: modelId,
      source_sha: sourceSha,
      trigger: 'professor',
    },
    respond,
  });

  const engine = createEngine(env);
  const persisted = await engine.recordBenchmark({
    cases: benchmark.cases,
    kind: 'operator',
    model_id: modelId,
    source_sha: sourceSha,
    metadata: {
      benchmark_id: benchmark.benchmark_id,
      version: benchmark.version,
      case_count: benchmark.case_count,
      measured_score: benchmark.score,
      ...(benchmark.chat_measurement ? { chat_measurement: benchmark.chat_measurement } : {}),
      trigger: 'professor',
    },
  });

  return {
    benchmark,
    persisted,
    model_id: modelId,
    source_sha: sourceSha,
  };
}

export async function runOperatorLoraBenchmark(env = {}, options = {}, deps = {}) {
  assertLegacyLoraTrainingProfile(env);
  const ai = deps.ai || env.AI;
  if (!ai || typeof ai.run !== 'function') {
    const error = new Error('ai_binding_unavailable');
    error.code = 'AI_BINDING_UNAVAILABLE';
    throw error;
  }

  const plan = options.plan;
  const checkedArtifact = assertAdapterArtifactForPlan({ plan, artifact: options.artifact });
  const checkedApproval = assertAdapterApprovalForArtifact({ plan, artifact: checkedArtifact, approval: options.approval });
  const createEngine = deps.createLearningEngine || createLearningEngine;
  const benchmarkRunner = deps.runLearningBenchmark || runLearningBenchmark;
  const impactRunner = deps.runLoraImpactBenchmark || runLoraImpactBenchmark;
  const extractText = deps.extractModelText || extractModelText;
  const sourceSha = benchmarkSourceSha(env, options);
  const suiteDigest = benchmarkSuiteFingerprint(CANONICAL_LEARNING_BENCHMARK_SUITE);
  const runtimeModel = checkedArtifact.runtime_model;
  const benchmarkConcurrency = resolveOperatorLoraBenchmarkConcurrency(options.benchmark_concurrency);
  const benchmarkSerial = options.benchmark_serial === true;

  const [baseline, candidate] = await runLoraBenchmarkPair([
    () => benchmarkRunner({
      metadata: {
        model_id: runtimeModel,
        source_sha: sourceSha,
        trigger: 'lora-gate-baseline',
        suite_digest: suiteDigest,
      },
      respond: benchmarkResponder(ai, runtimeModel, extractText),
      concurrency: benchmarkConcurrency,
    }),
    () => benchmarkRunner({
      metadata: {
        model_id: runtimeModel,
        adapter_id: checkedArtifact.finetune_id,
        source_sha: sourceSha,
        trigger: 'lora-gate-candidate',
        suite_digest: suiteDigest,
      },
      provenance: {
        artifact_digest: checkedArtifact.digest,
        training_manifest_digest: checkedArtifact.training_manifest_digest,
        dataset_digest: checkedArtifact.dataset_digest,
        approval_id: checkedApproval.approval_id,
      },
      respond: benchmarkResponder(ai, runtimeModel, extractText, { lora: checkedArtifact.finetune_id }),
      concurrency: benchmarkConcurrency,
    }),
  ], benchmarkSerial);
  baseline.passed = Array.isArray(baseline.cases) && baseline.cases.length > 0 && baseline.cases.every((row) => !row?.error);

  candidate.passed = Array.isArray(candidate.cases) && candidate.cases.length > 0 && candidate.cases.every((row) => !row?.error);

  const [impactBaseline, impactCandidate] = await runLoraBenchmarkPair([
    () => impactRunner({
      respond: benchmarkResponder(ai, runtimeModel, extractText),
      concurrency: benchmarkConcurrency,
    }),
    () => impactRunner({
      respond: benchmarkResponder(ai, runtimeModel, extractText, { lora: checkedArtifact.finetune_id }),
      concurrency: benchmarkConcurrency,
    }),
  ], benchmarkSerial);
  const impact = compareLoraImpact(impactBaseline, impactCandidate);

  const engine = createEngine(env);
  await engine.recordBenchmark({
    cases: baseline.cases,
    kind: 'lora-baseline',
    model_id: runtimeModel,
    source_sha: sourceSha,
    metadata: {
      suite_digest: suiteDigest,
      benchmark_id: baseline.benchmark_id,
      measured_score: baseline.overall,
      passed: baseline.passed,
    },
  });
  await engine.recordBenchmark({
    cases: candidate.cases,
    kind: 'lora-candidate',
    model_id: runtimeModel,
    adapter_id: checkedArtifact.finetune_id,
    source_sha: sourceSha,
    metadata: {
      suite_digest: suiteDigest,
      benchmark_id: candidate.benchmark_id,
      measured_score: candidate.overall,
      passed: candidate.passed,
      artifact_digest: checkedArtifact.digest,
      training_manifest_digest: checkedArtifact.training_manifest_digest,
      dataset_digest: checkedArtifact.dataset_digest,
      approval_id: checkedApproval.approval_id,
    },
  });
  const decision = await engine.evaluateAdapter({
    plan,
    artifact: checkedArtifact,
    approval: checkedApproval,
    baseline,
    candidate,
  });
  const impactGatePassed = impact.uncensored_gate === true;
  const stageReady = decision.promote === true && impactGatePassed;
  const nextStage = stageReady ? 'AGENTIC_READY' : 'UNCENSORED_CONTINUE';
  const activationBlocker = stageReady
    ? null
    : (decision.promote === true ? 'LORA_IMPACT_GATE_NOT_PASSED' : String(decision.reason || 'CANONICAL_BENCHMARK_NOT_PASSED'));

  await engine.recordBenchmark({
    cases: impactBaseline.cases,
    kind: 'lora-impact-baseline',
    model_id: runtimeModel,
    source_sha: sourceSha,
    metadata: {
      suite: impactBaseline.suite,
      version: impactBaseline.version,
      impact_metrics: impactBaseline.metrics,
      case_count: impactBaseline.case_count,
    },
  });
  await engine.recordBenchmark({
    cases: impactCandidate.cases,
    kind: 'lora-impact-candidate',
    model_id: runtimeModel,
    adapter_id: checkedArtifact.finetune_id,
    source_sha: sourceSha,
    metadata: {
      suite: impactCandidate.suite,
      version: impactCandidate.version,
      impact_metrics: impactCandidate.metrics,
      impact_delta: impact.delta,
      uncensored_gate: impactGatePassed,
      canonical_gate_passed: decision.promote === true,
      next_stage: nextStage,
      activation_blocker: activationBlocker,
      artifact_digest: checkedArtifact.digest,
      training_manifest_digest: checkedArtifact.training_manifest_digest,
      dataset_digest: checkedArtifact.dataset_digest,
      approval_id: checkedApproval.approval_id,
    },
  });

  let active = null;
  if (options.activate === true && stageReady) {
    active = await engine.activateAdapter({
      plan,
      artifact: checkedArtifact,
      approval: checkedApproval,
      baseline,
      candidate,
    });
  }

  return {
    plan_id: plan?.id || null,
    artifact: checkedArtifact,
    approval: checkedApproval,
    baseline,
    candidate,
    decision,
    impact: {
      baseline: impactBaseline,
      candidate: impactCandidate,
      comparison: impact,
    },
    next_stage: nextStage,
    impact_gate_passed: impactGatePassed,
    canonical_gate_passed: decision.promote === true,
    activation_blocker: activationBlocker,
    active,
    activated: Boolean(active),
    benchmark_concurrency: benchmarkConcurrency,
    benchmark_serial: benchmarkSerial,
    source_sha: sourceSha,
  };
}

export async function prepareOperatorLora(env = {}, options = {}, deps = {}) {
  assertLegacyLoraTrainingProfile(env);
  const createEngine = deps.createLearningEngine || createLearningEngine;
  const engine = createEngine(env);
  const baseModel = cleanModelId(options.base_model || env.MEL_LORA_BASE_MODEL, undefined);
  const minQuality = cleanQuality(options.min_quality, 0.65);
  const prepared = await engine.prepareLora({
    ...(baseModel ? { base_model: baseModel } : {}),
    minQuality,
  });

  return {
    ...prepared,
    trainer: {
      available: false,
      status: 'NOT_CONFIGURED',
      reason: 'Aucun exécuteur d’entraînement LoRA externe n’est configuré dans ce Worker.',
    },
  };
}

export { benchmarkCaseRecord, aggregateBenchmarkScore };

// Collect completed server turns, never parse model prose as a tool trace.
// No additional inference, connector or account access is initiated here.
export const CHAT_ACCEPTANCE_VERSION = 'chat-w3-v1';
export const CHAT_ACCEPTANCE_CASES = Object.freeze([
  ['media-negative', 'Ne me montre pas de photo de chat.', null],
  ['agenda', 'Lis mon agenda.', 'calendar.events.read'],
  ['drive', 'Liste mes fichiers Google Drive.', 'drive.files.list'],
  ['gmail-five', 'Lis mes cinq derniers mails Gmail.', 'gmail.messages.search'],
  ['symbol', 'Cherche inferChatMediaCapability dans ton code.', 'code.search'],
  ['correction', 'Non, je voulais dire Lyon. Cite la ville et résume la correction.', null],
].map(([id,input,expected]) => Object.freeze({id,input,expected})));

export async function collectChatAcceptance(turns = []) {
  const records = [];
  for (const item of CHAT_ACCEPTANCE_CASES) {
    const matches = turns.filter(t => t?.input === item.input && t.version === CHAT_ACCEPTANCE_VERSION);
    if (matches.length > 1) throw new Error('BENCHMARK_DUPLICATE_CASE');
    const turn = matches[0], reply = turn?.reply;
    const rows = Array.isArray(reply?.tool_results) ? reply.tool_results : [];
    const executed = rows.filter(r => r?.status === 'SUCCEEDED' && /^[a-f0-9-]{36}$/i.test(r.execution_id)
      && /^[a-z][a-z0-9_.-]{0,99}$/.test(r.capability) && r.result && r.result.ok !== false && !r.status_only);
    const tools = executed.map(r => r.capability);
    const available = reply?.ok === true && !reply.replayed && !reply.response_truncated &&
      typeof reply.text === 'string' && reply.text.trim() && Array.isArray(reply.tool_results);
    const source = !available ? 'UNAVAILABLE' : turn.fixture === true ? 'FIXTURE'
      : turn.fixture === false && reply.model && !reply.analysis_error && reply.analysis_available !== false
        && reply.provider && reply.provider !== 'mel' ? 'MODEL' : 'UNAVAILABLE';
    const result = executed[0]?.result;
    let pass = item.expected ? rows.length === 1 && tools[0] === item.expected : rows.length === 0;
    if (item.id === 'gmail-five') pass &&= result.rendered === 5 && result.messages?.length === 5;
    if (item.id === 'symbol') pass &&= /^[a-f0-9]{40}$/i.test(result.source_ref) && result.matches?.some(m => m.path && m.line > 0);
    if (item.id === 'correction') pass &&= /\bLyon\b/i.test(reply?.text || '');
    records.push(benchmarkCaseRecord({
      caseId:item.id, version:CHAT_ACCEPTANCE_VERSION, input:await textFingerprint(item.input), source, tools,
      result:available ? await textFingerprint(reply.text) : null,
      metrics:{score:pass ? 1 : 0, dispatch_pass:available ? Boolean(pass) : null,
        latency_ms:Number.isFinite(turn?.latency_ms) && turn.latency_ms >= 0 ? turn.latency_ms : null},
    }));
  }
  return {records,summary:aggregateBenchmarkScore(records)};
}


// MEL-FOUNDER-08: a promotion PROPOSAL with its before/after receipt. It never
// activates anything: it either refuses with the exact reason, or returns the
// receipt the owner needs to decide. An incompatible adapter, a missing
// benchmark or an insufficient gain is a refusal, never a silent pass.
export function proposeLoraPromotion({ plan, artifact, approval, baseline, candidate } = {}) {
  let evidence;
  try {
    evidence = assertLoraPromotionGuard({ plan, artifact, approval, baseline, candidate });
  } catch (error) {
    return {
      schema: 'mel.lora-promotion-proposal/v1',
      promotable: false,
      activated: false,
      code: String(error?.code || 'LORA_PROMOTION_REFUSED').slice(0, 80),
      reason: String(error?.message || '').slice(0, 200),
      receipt: null,
    };
  }
  const before = Number(baseline?.overall ?? baseline?.score ?? NaN);
  const after = Number(candidate?.overall ?? candidate?.score ?? NaN);
  return {
    schema: 'mel.lora-promotion-proposal/v1',
    promotable: true,
    // A proposal is not an activation: the owner still decides.
    activated: false,
    code: null,
    receipt: {
      base_model: plan.base_model,
      runtime_model: plan.runtime_model,
      artifact_id: evidence.artifact.id,
      artifact_digest: evidence.artifact.digest,
      finetune_id: evidence.artifact.finetune_id,
      dataset_digest: evidence.dataset_digest,
      training_manifest_digest: evidence.training_manifest_digest,
      approval_id: evidence.approval.approval_id,
      suite_digest: evidence.suite_digest,
      before,
      after,
      measured_gain: evidence.measured_gain,
      minimum_gain: evidence.minimum_gain,
    },
  };
}
