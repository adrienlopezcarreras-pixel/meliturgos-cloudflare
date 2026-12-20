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
  'evaluation.benchmark-contract.verify': Object.freeze({}),
  'security.prompt-injection-firewall.verify': Object.freeze({}),
  'mcp.compatibility.verify': Object.freeze({}),
  'knowledge.graph.verify': Object.freeze({}),
  'prompt.strategy.versioning.verify': Object.freeze({}),
  'api.versioning.verify': Object.freeze({}),
  'roadmap.final-report.verify': Object.freeze({}),
});
