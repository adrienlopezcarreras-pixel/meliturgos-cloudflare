import test from 'node:test';
import assert from 'node:assert/strict';
import { newCatalogModels } from '../scripts/workers-ai-catalog-diff.mjs';

test('catalog discovery keeps only unknown active text-generation models', () => {
  const text = { name: 'Text Generation' };
  const catalog = { result: [
    { name: '@cf/new/text', task: text, properties: [] },
    { name: '@cf/known/text', task: text, properties: [] },
    { name: '@cf/old/text', task: text, properties: [{ property_id: 'planned_deprecation_date', value: '2026-01-01' }] },
    { name: '@cf/new/embed', task: { name: 'Text Embeddings' }, properties: [] },
  ] };
  assert.deepEqual(newCatalogModels(catalog, ['@cf/known/text']), ['@cf/new/text']);
});

// MEL-AUDIT-06: catalog diff → idempotent benchmark proposals.
test('a new free Workers AI model yields one idempotent benchmark proposal; paid, deprecated, registered or measured models are excluded', async () => {
  const { benchmarkProposals } = await import('../scripts/workers-ai-catalog-diff.mjs');
  const { standardRegistry } = await import('../src/models/ModelRegistry.js');
  const registered = standardRegistry.list().map(model => model.id);
  const text = { name: 'Text Generation' };
  const catalog = { result: [
    { name: '@cf/new/free-coder', task: text, properties: [{ property_id: 'price', value: [{ price: 0 }] }] },
    { name: '@cf/new/free-coder', task: text, properties: [{ property_id: 'price', value: [{ price: 0 }] }] },
    { name: '@cf/new/paid-model', task: text, properties: [{ property_id: 'price', value: [{ unit: 'per M input tokens', price: 0.5 }] }] },
    { name: '@cf/old/gone', task: text, properties: [{ property_id: 'planned_deprecation_date', value: '2026-01-01' }] },
    { name: '@cf/new/already-measured', task: text, properties: [{ property_id: 'price', value: [{ price: 0 }] }] },
    { name: registered[0], task: text, properties: [{ property_id: 'price', value: [{ price: 0 }] }] },
    { name: '@cf/new/embedder', task: { name: 'Text Embeddings' }, properties: [{ property_id: 'price', value: [{ price: 0 }] }] },
  ] };
  const options = { registered, measured: ['@cf/new/already-measured'] };
  const first = benchmarkProposals(catalog, options);
  assert.deepEqual(first, [{ id: 'benchmark:@cf/new/free-coder', kind: 'BENCHMARK_PROPOSAL', model: '@cf/new/free-coder', status: 'PROPOSED' }]);
  assert.deepEqual(benchmarkProposals(catalog, options), first, 'same catalog, same proposals');
});

test('benchmark eligibility needs explicit zero prices on every duplicate and rejects retired or ambiguous models', async () => {
  const { benchmarkProposals } = await import('../scripts/workers-ai-catalog-diff.mjs');
  const { WORKERS_AI_RETIRED_20261120 } = await import('../src/models/workers-ai-retirements.js');
  const row = (name, value) => ({ name, task: { name: 'Text Generation' }, properties: [{ property_id: 'price', value }] });
  const result = [
    row('@cf/new/zero', [{ price: '0.00' }, { price: 0 }]),
    ...[null, undefined, -1, false, ' ', 'free', '0x0', '1e-9999', {}, [], [0, { price: 0.1 }]].map((v, i) => row('@cf/new/unknown-' + i, v)),
    { ...row('@cf/new/missing', 0), properties: [] },
    { ...row('@cf/new/bad', 0), properties: {} },
    row('@cf/new/paid', 0), row('@cf/new/paid', 1),
    row('@cf/new/old', 0), { ...row('@cf/new/old', 0), properties: [{ property_id: 'deprecated' }] },
    row('@cf/new/invalid\nvalue', 0), ...WORKERS_AI_RETIRED_20261120.map(name => row(name, 0)),
  ];
  for (const rows of [result, [...result].reverse()]) {
    assert.deepEqual(benchmarkProposals({ result: rows }).map(x => x.model), ['@cf/new/zero']);
  }
  assert.deepEqual(benchmarkProposals({ success: false, result }), []);
});

test('catalog CLI accepts --proposals without a measured file and never announces unknown prices as free', async t => {
  const { execFileSync } = await import('node:child_process');
  const { mkdtempSync, writeFileSync, rmSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'mel-catalog-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  const file = join(dir, 'catalog.json'), measured = join(dir, 'measured.json');
  writeFileSync(file, JSON.stringify({ result: ['zero', 'unknown', 'paid'].map((name, i) => ({
    name: '@cf/new/' + name, task: { name: 'Text Generation' }, properties: i === 1 ? [] : [{ property_id: 'price', value: i }],
  })) }));
  writeFileSync(measured, JSON.stringify(['@cf/new/zero']));
  const invoke = (...args) => JSON.parse(execFileSync(process.execPath, ['scripts/workers-ai-catalog-diff.mjs', file, ...args], { encoding: 'utf8' }));
  assert.deepEqual(invoke(), ['@cf/new/zero']);
  assert.deepEqual(invoke('--proposals').map(x => x.model), ['@cf/new/zero']);
  assert.deepEqual(invoke('--proposals', measured), []);
  assert.deepEqual(invoke(measured, '--proposals'), []);
});

test('ambiguous availability, explicit denial and conflicting payment veto all duplicates', async () => {
  const { benchmarkProposals } = await import('../scripts/workers-ai-catalog-diff.mjs');
  const model = { name: '@cf/new/coder', task: { name: 'Text Generation' },
    status: 'active', properties: [{ property_id: 'price', value: 0 }] };
  for (const flags of [{ authorized: false }, { paid: true }, { requires_paid_plan: true },
    { price: 1 }, { enabled: false }, { active: 'false' }, { deleted: true },
    { retired: true }, { status: 'inactive' }, { status: 'unknown' }]) {
    const result = [model, { ...model, ...flags }];
    assert.deepEqual(benchmarkProposals({ result }), []);
    assert.deepEqual(benchmarkProposals({ result: result.reverse() }), []);
  }
  assert.equal(benchmarkProposals({ result: [model] }).length, 1);
  for (const measured of [[undefined], [''], [' @cf/new/coder'], 'not-an-array']) {
    assert.throws(() => benchmarkProposals({ result: [model] }, { measured }), /MEASURED_MODEL_IDS_REQUIRED/);
  }
});

test('weekly catalog proposal API always excludes the canonical registry and supplied measurements', async () => {
  const { benchmarkProposals } = await import('../scripts/workers-ai-catalog-diff.mjs');
  const { standardRegistry } = await import('../src/models/ModelRegistry.js');
  const known = standardRegistry.list().find(m => m.id.startsWith('@cf/'));
  assert.ok(known);
  const measured = ['@cf/test/measured'];
  const result = [known.id, ...measured, '@cf/test/new'].map(name => ({
    name, task: { name: 'Text Generation' }, properties: [{ property_id: 'price', value: 0 }],
  }));
  assert.deepEqual(benchmarkProposals({ result }, { registered: [], measured }).map(p => p.model), ['@cf/test/new']);
  assert.throws(() => benchmarkProposals({ result }, { registered: [undefined] }), /REGISTERED_MODEL_IDS_REQUIRED/);
});
