#!/usr/bin/env node
// MEL-AUDIT-06. Offline catalog comparison only. A proposal never authorizes inference.
// Usage: node scripts/workers-ai-catalog-diff.mjs catalog.json [measured.json] [--proposals]
import { readFile } from 'node:fs/promises';
import { pathToFileURL } from 'node:url';
import { standardRegistry } from '../src/models/ModelRegistry.js';
import { isRetiredWorkersAIModel } from '../src/models/workers-ai-retirements.js';

function explicitZero(value) {
  const price = value?.price ?? value;
  return price === 0 || (typeof price === 'string' && /^0(?:\.0+)?$/.test(price.trim()));
}

function registryIds() {
  return standardRegistry.list().flatMap(model => [model.id, model.model_id]);
}

function validateIds(ids, code) {
  if (!Array.isArray(ids) || [...ids].some(id => typeof id !== 'string' || !id || id.trim() !== id)) {
    throw new Error(code);
  }
  return ids;
}

function catalogCandidates(catalog, registered, requireZeroPrice) {
  const excluded = new Set(registered);
  const candidates = new Set();
  if (catalog?.success === false || !Array.isArray(catalog?.result)) return [];
  for (const row of catalog.result) {
    const name = row?.name;
    if (typeof name !== 'string' || !/^@cf\/[\w.-]+\/[\w.-]+$/.test(name) || isRetiredWorkersAIModel(name)) continue;
    const props = row.properties === undefined ? [] : row.properties;
    if (!Array.isArray(props) || props.some(p => typeof p?.property_id !== 'string' || /deprecat|removed|retired/i.test(p.property_id))
      || row.deprecated || row.removed || row.disabled || row.active === false || /removed|deprecated|retired|disabled/i.test(row.status)) {
      excluded.add(name);
      continue;
    }
    const prices = props.filter(p => /^price$/i.test(p.property_id.trim()));
    if ((requireZeroPrice && !prices.length) || !prices.every(p => {
      const values = Array.isArray(p.value) ? p.value : [p.value];
      return values.length && values.every(explicitZero);
    })) {
      excluded.add(name);
      continue;
    }
    if (/^text generation$/i.test(row.task?.name)) candidates.add(name); else excluded.add(name);
  }
  // An unsafe duplicate vetoes the whole model, regardless of record order.
  return [...candidates].filter(name => !excluded.has(name)).sort();
}

// Additional catalog fields can veto a candidate even when its price
// property is zero. Apply each veto to the whole model, in either order.
function eligibleModels(catalog, excluded, requireZeroPrice) {
  if (!Array.isArray(catalog?.result) || (catalog.success !== undefined && catalog.success !== true)) return [];
  const blocked = new Set(excluded);
  for (const row of catalog.result) {
    if (!row) continue;
    if (row.retired || row.deleted || row.authorized === false || row.enabled === false
        || row.paid || row.requires_paid_plan || (row.active !== undefined && row.active !== true)
        || (row.status !== undefined && !/^(active|available)$/i.test(row.status))
        || (row.price !== undefined && !explicitZero(row.price))) blocked.add(row.name);
  }
  return catalogCandidates(catalog, blocked, requireZeroPrice);
}

// A descriptive inventory may include an unpriced model. The scheduled
// architecture audit and benchmark proposals below require explicit pricing.
export function newCatalogModels(catalog, registered = []) {
  return eligibleModels(catalog, registered, false);
}

export function benchmarkProposals(catalog, { registered = [], measured = [] } = {}) {
  const excluded = [
    ...validateIds(registryIds(), 'REGISTERED_MODEL_IDS_REQUIRED'),
    ...validateIds(registered, 'REGISTERED_MODEL_IDS_REQUIRED'),
    ...validateIds(measured, 'MEASURED_MODEL_IDS_REQUIRED'),
  ];
  return eligibleModels(catalog, excluded, true)
    .map(model => ({ id: `benchmark:${model}`, kind: 'BENCHMARK_PROPOSAL', model, status: 'PROPOSED' }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const files = args.filter(arg => arg !== '--proposals');
  if (files.length < 1 || files.length > 2) throw new Error('CATALOG_ARGUMENTS_INVALID');
  const catalog = JSON.parse(await readFile(files[0], 'utf8'));
  const measured = files[1] ? JSON.parse(await readFile(files[1], 'utf8')) : [];
  const proposals = benchmarkProposals(catalog, { measured });
  process.stdout.write(JSON.stringify(args.includes('--proposals') ? proposals : proposals.map(p => p.model)) + '\n');
}
