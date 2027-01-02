#!/usr/bin/env node
// Read-only, exhaustive ledger: source mappings are NOT runtime certifications.
import { flattenRoadmap } from '../src/roadmap/master-roadmap.js';
import { ROADMAP_PROOF_SOURCES, ROADMAP_TRUTH, ROADMAP_TRUTH_WINDOW_MS } from '../src/roadmap/roadmap-truth.js';

export function createCompleteEvidenceLedger(items = flattenRoadmap(), sources = ROADMAP_PROOF_SOURCES, runtimeTruth = null) {
  const runtimeAvailable = runtimeTruth?.available === true;
  if (runtimeAvailable && runtimeTruth.total !== items.length) throw new Error('ROADMAP_RUNTIME_TOTAL_MISMATCH');
  const seen = new Set();
  const rows = items.map(item => {
    if (seen.has(item.id)) throw new Error('DUPLICATE_ROADMAP_ID: '+item.id);
    seen.add(item.id);
    const mapped = Object.hasOwn(sources, item.id);
    const source = mapped ? sources[item.id] : null;
    const capabilities = [...(source?.capabilities || []), ...(source?.requiredCapabilities || [])];
    const hasRuntimeMapping = capabilities.length > 0 || (source?.computerActions?.length || 0) > 0;
    const runtime = runtimeAvailable ? runtimeTruth.items?.[item.id] : null;
    if (runtimeAvailable && !runtime) throw new Error('ROADMAP_RUNTIME_ITEM_MISSING: '+item.id);
    if (runtimeAvailable && !Object.values(ROADMAP_TRUTH).includes(runtime.truth))
      throw new Error('ROADMAP_RUNTIME_UNKNOWN_STATUS: '+item.id);
    // Keep individual evidence and dependency readiness separate.
    const dependencies = (item.depends_on || []).map(id => ({
      id, truth: runtimeAvailable ? runtimeTruth.items?.[id]?.truth || 'MISSING' : 'NOT_EVALUATED',
    }));
    if (runtime?.truth === 'VERIFIED_LIVE') {
      if (source?.external_receipt_required)
        throw new Error('ROADMAP_EXTERNAL_RECEIPT_REQUIRED: '+item.id);
      const proofs = runtime.proofs;
      if (!Array.isArray(proofs) || proofs.length === 0 ||
          !proofs.every(p => p && (['capability','computer','max-delivery'].includes(p.kind) ||
            (p.kind === 'registry' && source?.registryProof === p.id)) &&
            typeof p.id === 'string' && p.id.trim() && Number.isSafeInteger(p.ok) && p.ok > 0 &&
            (!(p.ko > 0) || (Number.isFinite(p.last_ko) && Number.isFinite(p.last_ok) && p.last_ok > p.last_ko))) ||
          !Number.isFinite(Date.parse(runtime.last_proof_at))) {
        throw new Error('ROADMAP_VERIFIED_WITHOUT_VALID_RECEIPT: '+item.id);
      }
      const delivered = proofs.length === 1 && proofs[0].kind === 'max-delivery';
      if (delivered) {
        if (hasRuntimeMapping) throw new Error('ROADMAP_RECEIPT_SOURCE_MISMATCH: '+item.id);
        const p = proofs[0];
        if (!/^full-candidate-ci#[0-9]+$/.test(p.id) ||
            !/^[a-f0-9]{40}$/i.test(String(p.candidate_sha || '')) ||
            !String(p.job_id || '').trim()) {
          throw new Error('ROADMAP_DELIVERY_RECEIPT_INVALID: '+item.id);
        }
      } else {
        const expected = [...capabilities.map(id => 'capability:'+id),
          ...(source?.computerActions || []).map(id => 'computer:'+id)];
        if (source?.registryProof) {
          expected.push('registry:'+source.registryProof);
          const receipt = proofs.find(p => p.kind === 'registry');
          const at = Date.parse(runtimeTruth.computed_at);
          if (!receipt || !/^[a-f0-9]{40}$/.test(runtimeTruth.deployed_sha || '') ||
              receipt.deployed_sha !== runtimeTruth.deployed_sha || receipt.ready_layer_count !== 10 ||
              !Number.isFinite(at) || !Number.isFinite(receipt.last_ok) ||
              receipt.last_ok <= at - ROADMAP_TRUTH_WINDOW_MS || receipt.last_ok > at) {
            throw new Error('ROADMAP_REGISTRY_RECEIPT_INVALID: '+item.id);
          }
        }
        const observed = proofs.map(p => p.kind+':'+p.id);
        if (!expected.length || observed.length !== expected.length ||
            new Set(observed).size !== observed.length ||
            expected.some(pair => !observed.includes(pair))) {
          throw new Error('ROADMAP_RECEIPT_SOURCE_MISMATCH: '+item.id);
        }
      }
    }
    return {
      id: item.id,
      title: item.title,
      declared_status: item.status,
      dependencies,
      ...(source?.registryProof ? { required_registry_proof: source.registryProof } : {}),
      required_external_receipt: source?.external_receipt_required || null,
      priority: item.priority,
      source_mapping: hasRuntimeMapping ? 'MAPPED_NOT_CERTIFIED' : 'NO_SOURCE',
      required_runtime_capabilities: capabilities,
      required_computer_actions: [...(source?.computerActions || [])],
      production_verification: runtime?.truth || 'NOT_EVALUATED',
      production_receipt: runtime?.truth === 'VERIFIED_LIVE' ? { last_proof_at:runtime.last_proof_at || null, proofs:runtime.proofs || [] } : null,
      verified_live: runtime?.truth === 'VERIFIED_LIVE',
    };
  });
  if (runtimeAvailable && Object.keys(runtimeTruth.items || {}).length !== rows.length)
    throw new Error('ROADMAP_RUNTIME_EXTRA_ITEM');
  const orphanMappings = Object.keys(sources).filter(id => !seen.has(id)).sort();
  return {
    schema:'mel.complete-roadmap-evidence-ledger/v1',
    generated_at:new Date().toISOString(),
    disclaimer:runtimeAvailable ? 'Runtime proof reflects supplied D1 audit evidence; source mappings and historical declared statuses alone never certify production.' : 'Declared DONE_VERIFIED and source mappings do not prove live execution. No D1 audit logs or production receipts were evaluated.',
    summary:{
      total:rows.length,
      declared_complete:rows.filter(x=>x.declared_status==='DONE_VERIFIED').length,
      declared_and_verified:runtimeAvailable ? rows.filter(x=>x.declared_status==='DONE_VERIFIED' && x.verified_live).length : null,
      with_unverified_dependencies:runtimeAvailable ? rows.filter(x=>x.dependencies.some(d=>d.truth!=='VERIFIED_LIVE')).length : null,
      mapped_not_certified:rows.filter(x=>x.source_mapping==='MAPPED_NOT_CERTIFIED').length,
      without_source:rows.filter(x=>x.source_mapping==='NO_SOURCE').length,
      verified_live:rows.filter(x=>x.verified_live).length,
      production_not_evaluated:rows.filter(x=>x.production_verification==='NOT_EVALUATED').length,
      orphan_mapping_count:orphanMappings.length,
    },
    orphan_mappings:orphanMappings,
    items:rows,
  };
}
const cliEntry = globalThis.process?.argv?.[1];
if (cliEntry) {
  const normalized = String(cliEntry).replace(/\\/g, '/');
  const absolute = normalized.startsWith('/') || /^[A-Za-z]:\//.test(normalized)
    ? normalized
    : `${String(globalThis.process.cwd()).replace(/\\/g, '/').replace(/\/$/, '')}/${normalized.replace(/^\.\//, '')}`;
  const pathname = decodeURIComponent(new URL(import.meta.url).pathname).replace(/^\/([A-Za-z]:\/)/, '$1');
  if (pathname === absolute) {
    globalThis.process.stdout.write(JSON.stringify(createCompleteEvidenceLedger(), null, 2)+'\n');
  }
}
