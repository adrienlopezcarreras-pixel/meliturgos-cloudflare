import { isRetiredCouncilExperience } from './retired-council-experience.js';
import { scoreBenchmarkResults } from '../evaluation/benchmarks.js';
import { aggregateBenchmarkScore } from './benchmark-suite.js';

const MAX_TEXT = 20_000;
const SECRETISH = /(bearer\s+[a-z0-9._~+/=-]{8,}|\bsk-[a-z0-9_-]{8,}|\bgh[pousr]_[a-z0-9]{12,}|(?:api[_ -]?key|token|password|secret|cookie|otp)\s*[:=]\s*[^\s,;]{6,})/i;

function bounded(value, max = MAX_TEXT) {
  const text = String(value ?? '').trim();
  return text.length > max ? text.slice(0, max) : text;
}

function assertSafeText(label, value) {
  const text = bounded(value);
  if (SECRETISH.test(text)) {
    const error = new Error(`LEARNING_SECRET_REJECTED:${label}`);
    error.code = 'LEARNING_SECRET_REJECTED';
    throw error;
  }
  return text;
}

function clamp01(value, fallback = 0) {
  const n = Number(value);
  if (!Number.isFinite(n)) return fallback;
  return Math.max(0, Math.min(1, n));
}

export function createCorrectionRecord({
  id = crypto.randomUUID(),
  source = 'teacher',
  domain = 'general',
  task = '',
  input,
  before,
  after,
  rationale,
  tests = [],
  tags = [],
  validated = false,
  quality = 0.5,
  created_at = Date.now(),
} = {}) {
  const record = {
    id: bounded(id, 200),
    source: bounded(source, 80) || 'teacher',
    domain: bounded(domain, 120) || 'general',
    task: assertSafeText('task', task).slice(0, 4000),
    input: assertSafeText('input', input),
    before: assertSafeText('before', before),
    after: assertSafeText('after', after),
    rationale: assertSafeText('rationale', rationale).slice(0, 8000),
    tests: Array.isArray(tests) ? tests.map(x => bounded(x, 300)).filter(Boolean).slice(0, 20) : [],
    tags: Array.isArray(tags) ? tags.map(x => bounded(x, 80)).filter(Boolean).slice(0, 20) : [],
    validated: validated === true,
    quality: clamp01(quality, 0.5),
    created_at: Number(created_at) || Date.now(),
  };

  if (!record.input || !record.before || !record.after || !record.rationale) {
    const error = new Error('LEARNING_CORRECTION_INCOMPLETE');
    error.code = 'LEARNING_CORRECTION_INCOMPLETE';
    throw error;
  }
  if (record.before === record.after) {
    const error = new Error('LEARNING_CORRECTION_NO_CHANGE');
    error.code = 'LEARNING_CORRECTION_NO_CHANGE';
    throw error;
  }
  return record;
}

export function toSftExample(record) {
  const row = createCorrectionRecord(record);
  return {
    id: row.id,
    domain: row.domain,
    quality: row.quality,
    messages: [
      { role: 'system', content: 'Réponds en appliquant les corrections validées de MELITURGOS sans reproduire les erreurs antérieures.' },
      { role: 'user', content: row.input },
      { role: 'assistant', content: row.after },
    ],
    metadata: {
      source: row.source,
      task: row.task,
      rationale: row.rationale,
      tests: row.tests,
      tags: row.tags,
      validated: row.validated,
      created_at: row.created_at,
    },
  };
}

export function toPreferenceExample(record) {
  const row = createCorrectionRecord(record);
  return {
    id: row.id,
    prompt: row.input,
    chosen: row.after,
    rejected: row.before,
    domain: row.domain,
    quality: row.quality,
    metadata: {
      rationale: row.rationale,
      tests: row.tests,
      tags: row.tags,
      validated: row.validated,
      created_at: row.created_at,
    },
  };
}

export function buildTrainingCorpus(records = [], { validatedOnly = true, minQuality = 0.65 } = {}) {
  const normalized = [];
  const rejected = [];
  for (const raw of Array.isArray(records) ? records : []) {
    try {
      const row = createCorrectionRecord(raw);
      if (isRetiredCouncilExperience(raw) || isRetiredCouncilExperience(row)) {
        rejected.push({ id: row.id, reason: 'RETIRED_COUNCIL_EXPERIENCE' });
        continue;
      }
      if (validatedOnly && !row.validated) {
        rejected.push({ id: row.id, reason: 'NOT_VALIDATED' });
        continue;
      }
      if (row.quality < minQuality) {
        rejected.push({ id: row.id, reason: 'QUALITY_TOO_LOW' });
        continue;
      }
      normalized.push(row);
    } catch (error) {
      rejected.push({ id: raw?.id || null, reason: error?.code || 'INVALID_RECORD' });
    }
  }

  return {
    accepted: normalized.length,
    rejected: rejected.length,
    sft: normalized.map(toSftExample),
    preference: normalized.map(toPreferenceExample),
    rejected_records: rejected,
  };
}

export function summarizeLearning(records = [], benchmarkRuns = []) {
  const rows = (Array.isArray(records) ? records : []).map(raw => {
    try { return createCorrectionRecord(raw); } catch { return null; }
  }).filter(Boolean);
  const validated = rows.filter(x => x.validated);
  const domains = {};
  for (const row of validated) {
    if (!domains[row.domain]) domains[row.domain] = { count: 0, quality_sum: 0 };
    domains[row.domain].count += 1;
    domains[row.domain].quality_sum += row.quality;
  }
  for (const value of Object.values(domains)) {
    value.average_quality = value.count ? value.quality_sum / value.count : 0;
    delete value.quality_sum;
  }

  const runs = Array.isArray(benchmarkRuns) ? benchmarkRuns.filter(Boolean) : [];
  const baseline = runs.find(x => x.kind === 'baseline') || null;
  const latest = runs.length ? runs[runs.length - 1] : null;
  const baselineScore = baseline ? Number(baseline.score) : null;
  const latestScore = latest ? Number(latest.score) : null;

  return {
    corrections_recorded: rows.length,
    corrections_validated: validated.length,
    validation_rate: rows.length ? validated.length / rows.length : 0,
    average_validated_quality: validated.length ? validated.reduce((n, x) => n + x.quality, 0) / validated.length : 0,
    domains,
    benchmark: {
      runs: runs.length,
      baseline_score: Number.isFinite(baselineScore) ? baselineScore : null,
      latest_score: Number.isFinite(latestScore) ? latestScore : null,
      absolute_gain: Number.isFinite(baselineScore) && Number.isFinite(latestScore) ? latestScore - baselineScore : null,
    },
  };
}

export const isBenchmarkScore = value => Number.isFinite(value) && value >= 0 && value <= 1;
const record = value => value !== null && typeof value === 'object' &&
  [Object.prototype, null].includes(Object.getPrototypeOf(value));
const positiveCount = value => Number.isSafeInteger(value) && value > 0;

export function benchmarkOverall(row) {
  if (!record(row)) return null;
  const value = Object.hasOwn(row, 'overall') ? row.overall : row.score;
  if (!isBenchmarkScore(value) || (Object.hasOwn(row, 'score') && row.score !== value)) return null;
  return value;
}

function domainScores(row) {
  const domains = Object.hasOwn(row, 'domains') ? row.domains : {};
  if (!record(domains)) return null;
  const result = new Map();
  for (const [name, value] of Object.entries(domains)) {
    const structured = record(value);
    const score = structured ? value.score : value;
    const count = structured && Object.hasOwn(value, 'cases') ? value.cases : null;
    if (!name.trim() || !isBenchmarkScore(score)) return null;
    if (structured && Object.hasOwn(value, 'cases') && !positiveCount(count)) return null;
    result.set(name, { score, count });
  }
  return result;
}

// Legacy receipts may contain only an aggregate. If details are supplied,
// check the actual cases on both sides, including their model measurements.
function checkedCases(row, domains) {
  if (!Object.hasOwn(row, 'cases')) return Object.hasOwn(row, 'chat_measurement') ? null : new Map();
  if (!Array.isArray(row.cases) || !row.cases.length) return null;
  if (Object.hasOwn(row, 'case_count') && row.cases.length !== row.case_count) return null;
  const cases = new Map();
  for (const item of row.cases) {
    if (!record(item) || typeof item.id !== 'string' || !item.id.trim() || cases.has(item.id) ||
        !domains.has(item.domain) || item.error || !isBenchmarkScore(item.score)) return null;
    const weight = Object.hasOwn(item, 'weight') ? item.weight : 1;
    if (!Number.isFinite(weight) || weight <= 0) return null;
    cases.set(item.id, { domain: item.domain, weight, score: item.score });
  }
  const scored = scoreBenchmarkResults(row.cases);
  if (scored.overall !== benchmarkOverall(row)) return null;
  for (const [key, { score, count }] of domains) {
    const actual = scored.domains[key];
    if (actual?.score !== score || (count !== null && actual.cases !== count)) return null;
  }
  if (Object.hasOwn(row, 'chat_measurement')) {
    const records = row.chat_measurement?.records;
    if (!Array.isArray(records) || records.length !== cases.size) return null;
    let summary;
    try { summary = aggregateBenchmarkScore(records); } catch { return null; }
    if (summary.scored_cases !== cases.size ||
        Object.keys(summary).some(key => summary[key] !== row.chat_measurement.summary?.[key])) return null;
    for (const measurement of records) {
      const item = cases.get(measurement.case_id);
      if (!item || item.score !== measurement.metrics.score || measurement.version !== row.version) return null;
      item.input = measurement.input;
    }
  }
  return cases;
}

// Compare the finite decimal values in the receipt. Binary subtraction can
// reject 0.03 - 0.01 at a 0.02 minimum. An epsilon would admit smaller gains.
function measuredChange(after, before, minimum) {
  const parts = [after, before, minimum].map(value => {
    const [mantissa, exponent = '0'] = String(value).split('e');
    const [whole, fraction = ''] = mantissa.split('.');
    return { units: BigInt(whole + fraction), scale: fraction.length - Number(exponent) };
  });
  const scale = Math.max(...parts.map(part => part.scale));
  const [end, start, limit] = parts.map(part => part.units * 10n ** BigInt(scale - part.scale));
  const delta = end - start;
  return { value: Number(String(delta) + 'e-' + scale), below: delta < limit };
}

export function decideAdapterPromotion({
  baseline,
  candidate,
  minOverallGain = 0.02,
  maxDomainRegression = 0.03,
} = {}) {
  const base = benchmarkOverall(baseline), next = benchmarkOverall(candidate);
  if (base === null || next === null) return { promote: false, reason: 'MISSING_BENCHMARK' };
  if (!isBenchmarkScore(minOverallGain) || !isBenchmarkScore(maxDomainRegression)) {
    return { promote: false, reason: 'INVALID_THRESHOLD' };
  }
  if (!next || [baseline, candidate].some(row => Object.hasOwn(row, 'passed') && row.passed !== true)) {
    return { promote: false, reason: 'FAILED_BENCHMARK' };
  }
  const { value: overallGain, below } = measuredChange(next, base, minOverallGain);
  if (next <= base || below) {
    return { promote: false, reason: 'INSUFFICIENT_GAIN', overall_gain: overallGain, regressions: [] };
  }
  const mismatch = { promote: false, reason: 'BENCHMARK_COVERAGE_MISMATCH' };
  const before = domainScores(baseline), after = domainScores(candidate);
  if (!before || !after || before.size !== after.size) return mismatch;
  const regressions = [];
  for (const [domain, { score, count }] of before) {
    const measured = after.get(domain);
    if (!measured || measured.count !== count) return mismatch;
    const change = measuredChange(measured.score, score, -maxDomainRegression);
    if (change.below) regressions.push({ domain, delta: change.value });
  }
  if (baseline.version !== candidate.version || baseline.case_count !== candidate.case_count ||
      (Object.hasOwn(baseline, 'case_count') && !positiveCount(baseline.case_count))) return mismatch;
  const original = checkedCases(baseline, before), proposed = checkedCases(candidate, after);
  if (!original || !proposed || original.size !== proposed.size) return mismatch;
  for (const [id, item] of original) {
    const updated = proposed.get(id);
    if (!updated || updated.domain !== item.domain || updated.weight !== item.weight || updated.input !== item.input) return mismatch;
  }
  if (regressions.length) return { promote: false, reason: 'DOMAIN_REGRESSION', overall_gain: overallGain, regressions };
  return { promote: true, reason: 'BENCHMARK_IMPROVED', overall_gain: overallGain, regressions: [] };
}

export const learningPolicy = Object.freeze({
  training_requires_validated_examples: true,
  minimum_quality: 0.65,
  secrets_allowed_in_training_corpus: false,
  base_model_weights_frozen_by_default: true,
  adapter_promotion_requires_benchmark_gain: true,
});
