# MAX2 candidate reconciliation — 2026-12-08

The candidate branch integrates main a8637c585d2ab9856e44668304a97232dfec7a00 and the previous candidate d428c7c85262da03370dd05ddaadb412f8be5440. Both histories are retained. The merge must not activate MAX2, deploy to Cloudflare, change owner controls or issue a Windows command.

## Compatibility
- Preserve the main strict local-only Companion contract (engine v1.5.42, daemon cloud disabled, no remote model, owner consent). Candidate receipt-backed requests also require light profile, fresh CPU admission, exact command/session/plan, and existing atomic queue.
- Main's existing AUGMENTIO Work-DAG compatibility path is retained for old checkpoints. The receipt-backed TASK path uses the same canonical bounded runner and CAS, no second scheduler, quota, mission table, or runtime lease. A local policy in a signed node or PC green marker denies cloud. The receipt-backed path requires an explicit policy and canonical DB; ordinary interrupted cloud nodes without receipts still cannot replay.
- Preserve main admission functions and tests; add the candidate tests to the targeted workflow, including the main worker-budget and local Work-DAG suites. Preserve the current zero-euro governor and exact plan proof.
- No production-readiness claim: candidate-only qualification and simulated providers. Runtime handoff, bridge publication, installed Windows/Ollama, zero actual cloud usage and owner cutover evidence remain open. No automatic fallback or production activation.
