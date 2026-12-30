// Historical XP is immutable evidence, not current execution policy. These
// specific records describe retired Council workflows, including old multi-
// coder instructions. Do not keyword-filter all Council mentions: historical
// refusals and independent security lessons must remain available.
export const RETIRED_COUNCIL_EXPERIENCE_IDS = Object.freeze([
  'bootstrap-evolution-gap-module-lab-20260916',
  'bootstrap-model-council-live-zero-cost-proof-20260922',
  'bootstrap-weekly-development-state-20260927',
  'work-device-evidence-server-resolved-20261016',
  'claude-github-token-no-workflow-chaining-20261023',
  'claude-council-rejection-resets-candidate-20261024',
  'claude-reasoning-model-token-budget-20261025',
  'claude-roadmap-contract-must-allow-verified-existing-20261030',
  'claude-handoff-must-carry-failure-reason-20261031',
  'claude-max-time-saving-playbook-20261031',
  'codex-council-negative-proof-survives-cache-invalidation-20261105',
  'codex-council-review-needs-unchanged-file-context-20261105',
  'codex-council-uses-shared-visible-answer-adapter-20261106',
  'mentor-top-code-fallback-without-specialist-label-20261108',
  'grok-fides-502-is-internal-neuron-meter-20261112',
  'grok-use-verified-software-roadmap-20261112',
  'codex-check-prepared-diff-before-council-20261217',
  'codex-max2-cycle-reel-priorite-et-livraison-20261221',
  'codex-max2-validation-puis-conseil-20261221',
]);
const retired = new Set(RETIRED_COUNCIL_EXPERIENCE_IDS);

function retiredId(id) {
  return typeof id === 'string' && retired.has(id.trim().replace(/^correction:/, ''));
}

// A persisted correction can be wrapped by MentorMemoryRepository. Inspect
// exact record identity, not free-form text, and never mutate the stored row.
export function isRetiredCouncilExperience(row) {
  if (retiredId(row?.id)) return true;
  let evidence = row?.evidence;
  if (typeof evidence === 'string') {
    try { evidence = JSON.parse(evidence); } catch { return false; }
  }
  return retiredId(evidence?.id);
}
