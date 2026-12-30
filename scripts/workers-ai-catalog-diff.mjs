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

// A descriptive inventory may include an unpriced model. The scheduled
// architecture audit and benchmark proposals below require explicit pricing.
export function newCatalogModels(catalog, registered = []) {
  return catalogCandidates(catalog, registered, false);
}

export function benchmarkProposals(catalog, { registered = [], measured = [] } = {}) {
  return catalogCandidates(catalog, [...registered, ...measured], true)
    .map(model => ({ id: `benchmark:${model}`, kind: 'BENCHMARK_PROPOSAL', model, status: 'PROPOSED' }));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const args = process.argv.slice(2);
  const files = args.filter(arg => arg !== '--proposals');
  if (files.length < 1 || files.length > 2) throw new Error('CATALOG_ARGUMENTS_INVALID');
  const catalog = JSON.parse(await readFile(files[0], 'utf8'));
  const registered = standardRegistry.list().map(m => m.id);
  const measured = files[1] ? JSON.parse(await readFile(files[1], 'utf8')) : [];
  if (!Array.isArray(measured) || measured.some(id => typeof id !== 'string')) throw new Error('MEASURED_MODEL_IDS_REQUIRED');
  const proposals = benchmarkProposals(catalog, { registered, measured });
  process.stdout.write(JSON.stringify(args.includes('--proposals') ? proposals : proposals.map(p => p.model)) + '\n');
}
