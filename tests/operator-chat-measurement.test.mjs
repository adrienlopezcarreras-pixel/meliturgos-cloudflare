import test from 'node:test';
import assert from 'node:assert/strict';
import { aggregateBenchmarkScore, benchmarkCaseRecord, runOperatorBenchmark } from '../src/learning/operator-actions.js';
import { runLearningBenchmark, scoreBenchmarkResponse } from '../src/learning/benchmark-suite.js';
import { LearningEngine } from '../src/learning/learning-engine.js';

test('CHAT-06 incomplete, empty, errored and invalid scores never become measured model answers', () => {
  const valid = { caseId: 'math', input: '2+2', version: 'v1', source: 'model', result: '4', metrics: { score: 1 } };
  const bad = [
    { result: '  ' }, { result: null }, { result: {} }, { metrics: { score: 1, error: 'TIMEOUT' } },
    ...[null, '', true, -1, 1.1, Infinity, NaN].map(score => ({ metrics: { score } })),
  ];
  for (const patch of bad) {
    const row = benchmarkCaseRecord({ ...valid, ...patch });
    assert.equal(row.metrics.score, null);
    assert.equal(aggregateBenchmarkScore([row]).scored_cases, 0);
  }
  assert.equal(aggregateBenchmarkScore([{ source: 'MODEL', metrics: { score: 1 } }]).overall, null);
  const a = benchmarkCaseRecord(valid);
  assert.throws(() => aggregateBenchmarkScore([a, a]), /DUPLICATE/);
  assert.throws(() => aggregateBenchmarkScore([a, benchmarkCaseRecord({ ...valid, version: 'v2' })]), /VERSION/);
});

test('CHAT-06 the versioned suite records only measured text, retaining failures in the full release gate', async () => {
  const cases = ['ok','wrong','blank','down'].map(id => ({
    id, domain: 'test', prompt: id, rubric: { must_include: ['success'] },
  }));
  const run = await runLearningBenchmark({ cases, measurementSource: 'MODEL', concurrency: 3, respond: async prompt => {
    if (prompt === 'down') throw new Error('PRIVATE_PROVIDER_TEXT');
    return { ok: 'success PRIVATE_ANSWER', wrong: 'wrong', blank: '  ' }[prompt];
  } });
  assert.equal(run.case_count, 4);
  assert.equal(run.score, 0.25);
  assert.deepEqual(run.chat_measurement.summary,
    { overall: 0.5, scored_cases: 2, fixture_cases: 0, unavailable_cases: 2 });
  const rows = run.chat_measurement.records;
  assert.deepEqual(rows.map(row => row.case_id), cases.map(row => row.id));
  assert.deepEqual(rows.map(row => row.source), ['MODEL', 'MODEL', 'UNAVAILABLE', 'UNAVAILABLE']);
  assert.deepEqual(rows.map(row => row.metrics.score), [1, 0, null, null]);
  for (const row of rows) {
    assert.equal(row.version, run.version);
    assert.match(row.input, /^sha256:[a-f0-9]{64}$/);
    assert.deepEqual(row.tools, []);
    if (row.source === 'MODEL') assert.match(row.result, /^sha256:[a-f0-9]{64}$/);
    else assert.equal(row.result, null);
    assert.ok(Number.isFinite(row.metrics.latency_ms));
  }
  assert.doesNotMatch(JSON.stringify(run), /PRIVATE_PROVIDER_TEXT|PRIVATE_ANSWER/);
});

test('CHAT-06 injected responses and outages do not train model routing, evidence survives a memory round trip', async () => {
  const writes = [];
  const memory = [];
  const engine = new LearningEngine({
    memory: { async remember(row) { memory.push(JSON.parse(JSON.stringify(row.evidence))); return row; } },
    performanceStore: { async recordBenchmark(row) { writes.push(row); return true; } },
  });
  const deps = { createLearningEngine: () => engine };
  const fixture = await runOperatorBenchmark({}, { measurementSource: 'MODEL' },
    { ...deps, ai: { async run() { return { response: 'PRIVATE_FIXTURE' }; } } });
  const unavailable = await runOperatorBenchmark({ AI: { async run() { return { response: '' }; } } }, {}, deps);
  assert.equal(fixture.benchmark.chat_measurement.summary.fixture_cases, fixture.benchmark.case_count);
  assert.equal(unavailable.benchmark.chat_measurement.summary.unavailable_cases, unavailable.benchmark.case_count);
  assert.equal(writes.length, 0);
  assert.equal(memory.length, 2);
  for (const row of memory) {
    assert.equal(row.metadata.chat_measurement.summary.overall, null);
    assert.equal(row.metadata.chat_measurement.records.length, row.cases);
    assert.ok(JSON.stringify(row).length < 12000);
    assert.doesNotMatch(JSON.stringify(row), /PRIVATE_FIXTURE/);
  }
});

test('CHAT-06 strict JSON compares nested values and complete key sets independently of key order', () => {
  const rubric = { json_equals: { ok: true, nested: { value: 4 } } };
  assert.equal(scoreBenchmarkResponse('{"nested":{"value":4},"ok":true}', rubric).score, 1);
  assert.equal(scoreBenchmarkResponse('{"nested":{"value":7},"ok":true}', rubric).score, 0);
  assert.equal(scoreBenchmarkResponse('{"nested":{},"ok":true}', rubric).score, 0);
});

test('CHAT-06 complete measurements survive D1 reload and only complete samples update the router', async t => {
  const { sqliteD1 } = await import('./helpers/sqlite-d1.mjs');
  const { MentorMemoryRepository } = await import('../src/learning/mentor-memory.js');
  const db = sqliteD1({ maintenanceFence: true });
  t.after(() => db.close());
  const writes = [];
  const makeEngine = () => new LearningEngine({
    memory: new MentorMemoryRepository(db),
    performanceStore: { async recordBenchmark(row) { writes.push(row); return true; } },
  });
  const deps = { createLearningEngine: makeEngine };
  let n = 0;
  const partial = await runOperatorBenchmark({ AI: { async run() {
    return { response: n++ ? 'Sample answer' : '' };
  } } }, {}, deps);
  assert.equal(partial.benchmark.chat_measurement.summary.unavailable_cases, 1);
  assert.equal(writes.length, 0);
  const completed = await runOperatorBenchmark({ AI: { async run() { return { response: 'Sample answer' }; } } }, {}, deps);
  assert.ok(writes.length > 0);
  const saved = await makeEngine().benchmarks();
  assert.equal(saved.length, 2);
  assert.ok(saved.some(item => item.metadata.chat_measurement.summary.unavailable_cases === 1));
  assert.ok(saved.some(item => item.metadata.chat_measurement.summary.scored_cases === completed.benchmark.case_count));
  assert.doesNotMatch(JSON.stringify(saved), /Sample answer/);
});
