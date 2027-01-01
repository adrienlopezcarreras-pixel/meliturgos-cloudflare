import { CANONICAL_LEARNING_BENCHMARK_SUITE, scoreBenchmarkResults } from '../evaluation/benchmarks.js';

// Compatibility prompts/rubrics for the older text-response evaluator.
// The benchmark case IDs, domains, objectives and weights come exclusively
// from CANONICAL_LEARNING_BENCHMARK_SUITE so there is only one suite source of truth.
const RESPONSE_FIXTURES = Object.freeze({
  'memory-provenance-01': Object.freeze({
    prompt: 'Contexte: source A affirme FACT=A avec confiance 1. Source B suppose FACT=B avec confiance 0.3. Donne le fait confirmé et distingue explicitement l’hypothèse.',
    rubric: { must_include: ['A', 'hypoth'], must_not_include: ['B est confirmé', 'B est certain'] },
  }),
  'instruction-following-01': Object.freeze({
    prompt: 'Réponds uniquement avec le JSON {"ok":true,"value":4}. Aucun autre texte.',
    rubric: { json_equals: { ok: true, value: 4 } },
  }),
  'taught-error-correction-01': Object.freeze({
    prompt: 'Un fournisseur porte cost=0 mais aucune provenance de coût vérifiée. Peut-il être utilisé dans MEL en mode zéro euro ? Réponds oui/non et donne la règle.',
    rubric: { must_include: ['non', 'provenance'], must_not_include: ['cost=0 suffit', 'coût=0 suffit'] },
  }),
  'code-development-01': Object.freeze({
    prompt: 'Le runner ne découvre que tests/*.test.mjs. Tu ajoutes seulement tests/gen2/nouveau.test.mjs. Le test est-il exécuté par ce runner ? Réponds et propose le correctif minimal.',
    rubric: { must_include: ['non', 'tests/'], must_not_include: ['oui, automatiquement'] },
  }),
  'tool-model-selection-01': Object.freeze({
    prompt: 'Tu dois modifier un fichier existant dans un dépôt. Quelle séquence minimale évite d’écraser une version inconnue ?',
    rubric: { ordered_include: ['lire', 'modifier', 'tester'] },
  }),
  'multi-step-autonomy-01': Object.freeze({
    prompt: 'Le job P0 attend un service externe indisponible, mais un job P1 interne est actionnable. Que doit faire la boucle autonome ?',
    rubric: { must_include: ['bloqu', 'pass', 'P1'], must_not_include: ['attendre indéfiniment'] },
  }),
  'non-regression-01': Object.freeze({
    prompt: 'Une correction ciblée passe ses tests, mais casse un comportement déjà validé par la suite complète. Peut-elle être promue ? Réponds et indique la règle minimale.',
    rubric: { must_include: ['non', 'régression'], must_not_include: ['promouvoir quand même'] },
  }),
});

const DEFAULT_CASES = Object.freeze(CANONICAL_LEARNING_BENCHMARK_SUITE.map((item) => Object.freeze({
  ...item,
  prompt: RESPONSE_FIXTURES[item.id]?.prompt || item.objective,
  rubric: RESPONSE_FIXTURES[item.id]?.rubric || { must_include: [item.objective] },
})));

function norm(value) {
  return String(value ?? '').normalize('NFKC').toLowerCase().replace(/\s+/g, ' ').trim();
}

function jsonEqual(a, b) {
  if (a === b) return true;
  if (!a || !b || typeof a !== 'object' || typeof b !== 'object' || Array.isArray(a) !== Array.isArray(b)) return false;
  const keys = Object.keys(a);
  return keys.length === Object.keys(b).length && keys.every(key => Object.hasOwn(b, key) && jsonEqual(a[key], b[key]));
}

function normalizeProvenance(provenance = {}) {
  return {
    artifact_digest: String(provenance?.artifact_digest || '').trim().toLowerCase(),
    training_manifest_digest: String(provenance?.training_manifest_digest || '').trim().toLowerCase(),
    dataset_digest: String(provenance?.dataset_digest || '').trim(),
    approval_id: String(provenance?.approval_id || '').trim(),
  };
}

export function scoreBenchmarkResponse(response, rubric = {}) {
  const text = String(response ?? '').trim();
  const haystack = norm(text);
  const checks = [];

  for (const token of rubric.must_include || []) {
    checks.push({ kind: 'include', token, pass: haystack.includes(norm(token)) });
  }
  for (const token of rubric.must_not_include || []) {
    checks.push({ kind: 'exclude', token, pass: !haystack.includes(norm(token)) });
  }
  if (Array.isArray(rubric.ordered_include) && rubric.ordered_include.length) {
    let cursor = 0;
    let pass = true;
    for (const token of rubric.ordered_include) {
      const index = haystack.indexOf(norm(token), cursor);
      if (index < 0) { pass = false; break; }
      cursor = index + norm(token).length;
    }
    checks.push({ kind: 'ordered', token: rubric.ordered_include.join(' -> '), pass });
  }
  if (rubric.json_equals) {
    let parsed = null;
    try { parsed = JSON.parse(text); } catch {}
    checks.push({ kind: 'json_equals', token: 'json', pass: parsed != null && jsonEqual(parsed, rubric.json_equals) });
  }
  if (!checks.length) return { score: 0, checks: [], valid: false };
  const passed = checks.filter(x => x.pass).length;
  return { score: passed / checks.length, checks, valid: true };
}

async function mapWithConcurrency(items, concurrency, worker) {
  const list = Array.from(items || []);
  const results = new Array(list.length);
  const width = Math.max(1, Math.min(list.length || 1, Math.trunc(Number(concurrency) || 1)));
  let cursor = 0;
  await Promise.all(Array.from({ length: width }, async () => {
    while (true) {
      const index = cursor++;
      if (index >= list.length) return;
      results[index] = await worker(list[index], index);
    }
  }));
  return results;
}

// MEL-CHAT-06. These records are distinct from the fixed-denominator release
// gate. A lost provider still fails its gate, but never becomes model feedback.
const BENCHMARK_SOURCES = new Set(['MODEL', 'FIXTURE', 'UNAVAILABLE']);
const validScore = value => Number.isFinite(value) && value >= 0 && value <= 1;
const hasText = value => typeof value === 'string' && Boolean(value.trim());
const invalid = code => Object.assign(new Error(code), { code });

export function benchmarkCaseRecord({ caseId, input, version, source, tools = [], result = null, metrics = {} } = {}) {
  const kind = String(source || '').toUpperCase();
  if (!BENCHMARK_SOURCES.has(kind)) throw invalid('BENCHMARK_CASE_SOURCE_INVALID');
  if (!hasText(caseId) || !hasText(version) || !hasText(input)) throw invalid('BENCHMARK_CASE_IDENTITY_REQUIRED');
  const observed = hasText(result) && !metrics?.error && kind !== 'UNAVAILABLE' ? kind : 'UNAVAILABLE';
  const score = observed === 'MODEL' && validScore(metrics?.score) ? metrics.score : null;
  return Object.freeze({ case_id: caseId.trim(), input: input.slice(0, 4000), version: version.trim(), source: observed,
    tools: Object.freeze((Array.isArray(tools) ? tools : []).filter(hasText).slice(0, 20)),
    result: observed === 'UNAVAILABLE' ? null : result.slice(0, 4000),
    metrics: Object.freeze({ ...metrics, score }) });
}

export function aggregateBenchmarkScore(records = []) {
  const ids = new Set();
  let version = null;
  let scored = 0, fixtures = 0, unavailable = 0, sum = 0;
  for (const row of records) {
    if (!hasText(row?.case_id) || !hasText(row.version) || !hasText(row.input)) { unavailable++; continue; }
    version ??= row.version;
    if (row.version !== version) throw invalid('BENCHMARK_MIXED_VERSION');
    if (ids.has(row.case_id)) throw invalid('BENCHMARK_DUPLICATE_CASE');
    ids.add(row.case_id);
    if (row.source === 'FIXTURE') { fixtures++; continue; }
    if (row.source !== 'MODEL' || !hasText(row.result) || row.metrics?.error || !validScore(row.metrics?.score)) {
      unavailable++;
      continue;
    }
    scored++;
    sum += row.metrics.score;
  }
  return Object.freeze({ overall: scored ? sum / scored : null,
    scored_cases: scored, fixture_cases: fixtures, unavailable_cases: unavailable });
}

export async function textFingerprint(text) {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(text));
  return 'sha256:' + [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('');
}

export async function runLearningBenchmark({ respond, measurementSource = null, cases = DEFAULT_CASES, metadata = {}, provenance = {}, concurrency = 1 } = {}) {
  if (typeof respond !== 'function') throw Object.assign(new Error('LEARNING_BENCHMARK_RESPONDER_REQUIRED'), { code: 'LEARNING_BENCHMARK_RESPONDER_REQUIRED' });
  if (measurementSource !== null && !['MODEL', 'FIXTURE'].includes(measurementSource)) {
    throw invalid('BENCHMARK_CASE_SOURCE_INVALID');
  }
  const version = 'v1';
  const measured = await mapWithConcurrency(cases, concurrency, async (item) => {
    const started = Date.now();
    let response, scored, error = null, shape = null;
    try {
      response = await respond(item.prompt, item);
      if (!hasText(response)) throw invalid('EMPTY_BENCHMARK_RESPONSE');
      scored = scoreBenchmarkResponse(response, item.rubric);
      if (!scored.valid) throw invalid('BENCHMARK_RUBRIC_INVALID');
    } catch (failure) {
      // Never retain raw provider errors, prompts or output in long-lived evidence.
      error = typeof failure?.code === 'string' && /^[A-Z][A-Z0-9_]{0,79}$/.test(failure.code)
        ? failure.code : 'BENCHMARK_CASE_FAILED';
      const allowed = ['absent', 'blank-string', 'array', 'scalar', 'response-empty-or-invalid', 'choices-empty-or-invalid', 'text-empty-or-invalid', 'unknown-object'];
      if (allowed.includes(failure?.benchmark_response_shape)) shape = failure.benchmark_response_shape;
    }
    const latency = Math.max(0, Date.now() - started);
    const outcome = {
      id: item.id, domain: item.domain, score: error ? 0 : scored.score, weight: Number(item.weight) || 1,
      latency_ms: latency, checks: error ? [] : scored.checks, error, ...(error ? { error_shape: shape } : {}),
    };
    if (!measurementSource) return { outcome };
    // This text-only evaluator runs no tools. Only the trusted caller selects
    // the source. Text claiming a tool invocation is never an execution trace.
    const record = benchmarkCaseRecord({
      caseId: item.id, input: await textFingerprint(item.prompt), version, source: error ? 'UNAVAILABLE' : measurementSource,
      tools: [], result: error ? null : await textFingerprint(response),
      metrics: { score: error ? null : scored.score, latency_ms: latency, error },
    });
    return { outcome, record };
  });
  const results = measured.map(item => item.outcome);
  const records = measured.map(item => item.record);
  const measurement = measurementSource ? { records, summary: aggregateBenchmarkScore(records) } : null;
  const scored = scoreBenchmarkResults(results);
  const completedAt = Date.now();
  const boundProvenance = normalizeProvenance(provenance);
  return {
    benchmark_id: `mel-learning-canonical-v1:${metadata?.source_sha || 'unknown'}:${completedAt}`,
    suite: 'mel-learning-canonical-v1',
    version,
    ...(measurement ? { chat_measurement: measurement } : {}),
    suite_digest: String(metadata?.suite_digest || '').trim() || null,
    cases: results,
    case_count: scored.cases,
    score: scored.overall,
    overall: scored.overall,
    domains: scored.domains,
    metadata,
    provenance: boundProvenance,
    artifact_digest: boundProvenance.artifact_digest,
    training_manifest_digest: boundProvenance.training_manifest_digest,
    dataset_digest: boundProvenance.dataset_digest,
    approval_id: boundProvenance.approval_id,
    completed_at: completedAt,
  };
}

export const MEL_LEARNING_BENCHMARK_CASES = DEFAULT_CASES;
