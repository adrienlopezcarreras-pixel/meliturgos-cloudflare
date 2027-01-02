import { createAlternativeRegistry, sovereigntyCoverageFromRegistry } from '../portability/prevalidated-alternative-registry.js';
import { liveTechnicalSovereigntyReport } from '../portability/technical-sovereignty-live.js';

// The bundle self-test exercises software only. Check the existing provider
// receipts without invoking prevalidation or D1AlternativeRegistryStore.ready()
// (which can create a table). Never return provider configuration to clients.
export async function readSovereigntyEvidence(db, sha, since, now) {
  if (!/^[a-f0-9]{40}$/.test(sha)) return { error: 'DEPLOYED_SHA_REQUIRED' };
  try {
    const row = await db.prepare('SELECT registry_json FROM mel_alternative_registry WHERE id=?')
      .bind('technical-sovereignty-alternatives').first();
    const records = JSON.parse(row?.registry_json || 'null')?.all;
    if (!Array.isArray(records)) return { error: 'SOVEREIGNTY_REGISTRY_UNAVAILABLE' };

    const registry = createAlternativeRegistry(records.filter(record =>
      String(record?.proof?.source_sha || '').toLowerCase() === sha &&
      Date.parse(record.proof.verified_at) > since &&
      record.added_cost_eur === 0 &&
      (record.layer !== 'ai' || (record.low_refusal === true &&
        record.provider !== 'local-companion-ai' && record.endpoint_class !== 'paired-windows-localhost-ai'))
    ), { now });
    const coverage = sovereigntyCoverageFromRegistry(registry, { now });
    const report = liveTechnicalSovereigntyReport(registry, { now });
    if (!coverage.fully_covered || !coverage.ai_low_refusal_ready || !report.fully_sovereign ||
        report.ready_layer_count !== 10 || report.layer_count !== 10) {
      return { error: 'MEL_SOV_01_INCOMPLETE', missing_layers: [...new Set([
        ...coverage.uncovered_layers, ...report.blocked_layers.map(layer => layer.id),
      ])] };
    }
    const last_ok = Math.min(...registry.all.filter(r => r.prevalidated).map(r => Date.parse(r.proof.verified_at)));
    return { ok: 1, last_ok, deployed_sha: sha, ready_layer_count: report.ready_layer_count };
  } catch {
    return { error: 'SOVEREIGNTY_REGISTRY_UNAVAILABLE' };
  }
}
