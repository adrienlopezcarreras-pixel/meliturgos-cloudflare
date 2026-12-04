# MANIFEST-07 — archived prepared snapshot

The archived JSON is byte-for-byte identical to `prepared/MEL-MANIFEST-07.json` on main `1f31f9b2ddbe313258aba8ba3b61701619763de2` (Git blob `96aa9364547885cdc2a763f04f28d4aec80db724`). All three target files already matched that main exactly: `src/evaluation/capability-watch-runtime.js`, `tests/gen2/capability-watch.test.mjs`, and `tests/capability-watch-runtime.test.mjs`. The repository handoff instructions require retiring delivered snapshots; the original is preserved here, as in `archive/prepared-superseded-20261104/README.md`.

The superseding GEN2-42 repair remains in the source and regression tests; its refreshed package snapshot also remains in Git history (`d867e0f1b9d5df8bcfbc24ad6175cb26a8379a8a`). Keeping the obsolete executable package would either overwrite the repair or fail its exact-base guard. Any future need for a prepared MANIFEST-07 proposal must use the existing supervised preparation mechanism against the current base.

This archival changes no roadmap acceptance, D1 record, Teacher or Council approval, release gate, or production control. The original code and regression tests remain active. Full CI and normal Council review are required before promotion. It addresses the oversized single-line generated diff in promotion run 47373639961 without truncating the diff or changing review limits.
