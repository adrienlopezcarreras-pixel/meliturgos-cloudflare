# Release policy — publication, qualification, certification (2026-12-09)

Routine production publication is not certification of every capability.

## Publication
- Existing exact approved source, runtime dependency security check, syntax, encrypted backup, restore admission, immediate auth/OAuth, HTTP and core production integrity gates remain blocking; failures retain rollback.
- Full candidate tests may be reused **only** if GitHub independently reports the canonical candidate workflow and current attempt green for the exact SHA, all required steps successful, and both evidence artifacts present and unexpired. Otherwise the normal full suite runs. No reuse across different SHAs, no targeted suite treated as full.
- Routine publication defers live Council, generated AI planning, Browser/File and the twelve live media probes. Deferred is not verified. Do not start or restore MAX, or release a repair hold, from a routine publication. Preserve explicit owner stop, MAX2 reauthorization and receipt gates.

## Functional qualification
- Existing Linux/Windows contract suites, component CI, and canonical full candidate suite remain.
- The independent release-downstream-proof-decoupled workflow can be dispatched with the exact serving SHA when its browser, file, skills or sovereignty proofs are needed. Do not launch it in parallel with identical inline browser/file probes.
- Existing post-release-proof-suite manual full and weekly qualification lanes remain separate from routine deploys. They must report real results. They may invoke external providers: do not run them for LOCAL_ONLY supervision or without the relevant provider authorization.
- No changes to the underlying model, local compute or cost authorization policy.

## Full release certification
- Explicit manual owner request: full_certification=true (or an existing owner MAX start/restore input). Require DEPLOY_APPROVED, owner actor, no autonomous dispatch and no Companion-only release. Keep all original strict live Council, AI planning, media, Browser/File and core checks.
- Full-certification marker is issued only when these real gates complete and live MEDIA-02 is verified; independently successful post-release health is also required for the repair/owner-start callback. A skipped gate is not proof.
- MAX2 still requires its separate exact-SHA owner grant; no new activation permissions.
- Independent certification of an already published SHA does not automatically start MAX. The existing duplicate-deploy gate is deliberately retained; a later fully independent activation workflow will need its own exact-SHA proof and owner command, not a bypass.

## Remaining optimization work
- Measure actual run times after merge and serving-SHA publication. No promised speedup for an exact candidate without reusable CI.
- Review other roadmap drills (SDK, long context, agents, legacy migrations, research) for explicit dependency/activation gates before moving them. Do not remove integrity, recovery or safety checks.
- Do not claim production or Windows acceptance from contract tests.

## Signed external heartbeat

The external monitor uses the dedicated GitHub Actions secret `MEL_CONTINGENCY_PROBE_HMAC_KEY`. Provision a random key of at least 32 characters with no surrounding whitespace or line breaks. Keep the value in the secret stores. During the approved release, the preflight validates the inventory and adds this binding to the existing protected deployment file only when the Worker has no binding by that name. Existing Worker keys are preserved. A mismatch requires a coordinated owner rotation. No extra Worker deployment is performed.

A missing signer raises a warning and does not disable unrelated releases. A reachable public endpoint alone cannot certify delivery. Check the monitor's `probe-delivery.json` for `PROBE_PERSISTED` and HTTP 202. Unsigned reports, a rejected signature or a replay do not qualify. This check grants no permission to fail over or restart MAX. Run `node --test tests/contingency-heartbeat-release.test.mjs tests/contingency-probe-inbox.test.mjs` for the isolated contract.
