// These handlers own their fixtures. Each runs in memory with no account,
// live provider or device. Never infer eligibility from a ".verify" suffix.
// Success covers the named contract only, not the underlying live service.
export const ISOLATED_CONTRACT_SAMPLES = Object.freeze({
  'models.council-contract.verify': Object.freeze({}),
  'council.teacher-escalation.verify': Object.freeze({}),
  'connectors.sdk-catalog.verify': Object.freeze({}),
  'models.task-learning.verify': Object.freeze({}),
  'memory.exchange-sync.verify': Object.freeze({}),
  'context.interpreter.verify': Object.freeze({}),
  'context.long-decisions.verify': Object.freeze({}),
  'models.router-fallback.verify': Object.freeze({}),
  'models.registry.verify': Object.freeze({}),
  'evaluation.model-watch.verify': Object.freeze({}),
  'evolution.proof-loop.verify': Object.freeze({}),
  'evaluation.benchmark-contract.verify': Object.freeze({}),
  'security.prompt-injection-firewall.verify': Object.freeze({}),
  'mcp.compatibility.verify': Object.freeze({}),
  'knowledge.graph.verify': Object.freeze({}),
  'prompt.strategy.versioning.verify': Object.freeze({}),
  'api.versioning.verify': Object.freeze({}),
  'roadmap.final-report.verify': Object.freeze({}),
  'identity.portability.verify': Object.freeze({}),
  'continuity.life-contingency.verify': Object.freeze({}),
  'audit.development.verify': Object.freeze({}),
  'audit.domain-findings.verify': Object.freeze({}),
  'audit.architecture-report.verify': Object.freeze({}),
  'audit.core-clock.verify': Object.freeze({}),
  'audit.new-model.verify': Object.freeze({}),
  'audit.outcome-loop.verify': Object.freeze({}),
  'autonomy.runtime-lease.verify': Object.freeze({}),
  'backup.isolated-restore.verify': Object.freeze({}),
});

// Only the audited, immutable fixture is eligible. A replacement provider,
// version, privilege or caller-supplied sample requires a separate review.
export function matchesIsolatedContract(record, sample) {
  const output = record.output_schema;
  return Object.hasOwn(ISOLATED_CONTRACT_SAMPLES, record.id)
    && sample === ISOLATED_CONTRACT_SAMPLES[record.id]
    && record.provider === 'core' && record.category === 'diagnostic'
    && record.version === '1.0.0' && record.enabled === true && record.risk === 'LOW'
    && record.approval?.required !== true
    && Array.isArray(record.permissions) && record.permissions.length === 0
    && record.input_schema?.type === 'object' && record.input_schema.additionalProperties === false
    && output?.type === 'object' && output.properties?.ok?.type === 'boolean'
    && Array.isArray(output.required) && output.required.includes('ok');
}
