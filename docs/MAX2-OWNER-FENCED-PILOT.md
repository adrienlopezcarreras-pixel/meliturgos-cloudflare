# MAX2 owner-fenced first mission — candidate integration

This candidate connects the existing single-flight runtime to MAX2 only when a specific clean Teacher-approved mission is selected by an explicit authenticated owner grant. Default: disabled; MAX1 is unchanged. No new scheduler, endpoint, lease, quota, table or credential. This is not a production approval or evidence of live qualification.

- Deployment must explicitly enable `MEL_MAX2_RUNTIME_ENABLED=true`. No value has been set in production by this change.
- The existing authenticated POST /api/gen2/autonomy/max accepts an optional `max2_cutover` request, schema `mel.max2.cutover-request/v1`. Explicit confirm, exact jobId, candidateSha, workerSha, teacherRequestId, owner-reviewed safetyReviewDigest, METERED_CLOUD, two distinct modelSpecs, implementationSpec, ttlMinutes 5–120 are required. The three reservation estimates together must not exceed the existing 5400 background share. Existing launch readiness and the already-active owner control must be valid; a paused control cannot be resumed by this request. A CAS refuses issuance while the existing heartbeat lease is held or the job snapshot changes.
- The persisted `mel.max2.owner-cutover/v1` record is in the existing owner control row. Every candidate tick revalidates the control version, exact worker SHA, grant, lease, maintenance, job and Teacher approval. The safety review digest is an owner's explicit attestation, not automatic incident verification. No grant has been issued here.
- The pilot uses only the existing tracked meter and existing zero-euro gate. A selected/available local PC refuses metered execution. Independent local model provenance, real zero-neuron inference, verification-only decisions and repair transitions are not yet qualified. They wait, never fall back to MAX1.
- Dispatch and atomic claim check the owner grant and canonical planning/package byte digests. Precommit checks authorization again. Owner stop/release pause invalidates the grant. Expiration, changed job or revoked approval never permits implicit retries. An expired or revoked marked job is preserved for reconciliation rather than silently converted to MAX1.
- Actual deployment and pilot activation remain gated on explicit owner authorization and the live safety diagnosis; all current tests are isolated and synthetic.

## LOCAL_ONLY manifest-digest transport (candidate server contract)
The strict local receipt step now optionally pins a 64-hex Ollama manifest digest in its operation identity, request digest, signed DAG node, command payload and observed receipt. A pinned command is refused unless the paired engine advertises `local_only_model_digest_contract: "v1"`; an altered or absent returned digest is not a valid receipt and cannot trigger replay. Existing unpinned legacy laboratory paths are unchanged. This is a server-side contract only, not a claim that the currently installed Companion implements it. Companion must derive the digest from the exact installed local model, verify it before and after the localhost inference, reject aliases or changed manifests, and honor the profile, owner model restrictions and no-bootstrap policy. Two model names alone are not proof of two distinct model artifacts. The owner grant and planner still refuse LOCAL_ONLY until that end-to-end contract and bounded prompt/code generation have been qualified. No production activation is authorized.

The completed, signed two-model planning DAG can now expose a separate read-only `MAX2_LOCAL_PLANNING_EVIDENCE_OBSERVED` result when the two exact local model manifests, names, command IDs and receipt IDs differ on the same paired device. It reports no remote provider attempts, no release authorization and no verified production neuron delta. Alias names sharing one manifest do not qualify. This evidence is deliberately not yet accepted as a cloud planning proposal or owner cutover.

## Bounded LOCAL_ONLY planner candidate
The approved planner now accepts two exact local model manifests on one paired device, prepares the canonical signed receipt DAG, and reuses the existing quality validator on the returned local evidence. It uses a compact UTF-8 bounded prompt (1900 bytes) and refuses oversize contexts instead of truncating mission/Teacher evidence. This is a conservative input bound, not a measured tokenizer guarantee. Local evidence remains explicitly read-only with no fabricated cloud provider identities or proposal publication. Owner runtime activation, complete local code/Bridge publication, real model availability and measured zero-neuron qualification remain gated.

## LOCAL_ONLY candidate package lab
The optional candidate-only publication authority now joins two pinned local planning receipts to a bounded exact-edit coder and a third pinned local receipt. Prepared and generated package paths retain the existing code scope and regression validation. Local provider-attempt lists remain empty, and a cached result is observed rather than reinferred. Production runtime still selects only the evidence-only local pilot and the Bridge claim gate denies LOCAL_ONLY until independent end-to-end live qualification and explicit owner approval. Larger code contexts wait for bounded decomposition, never cloud fallback.

## Owner-fenced local candidate publication
A LOCAL_ONLY grant may explicitly select `localPublication: true`, in addition to the local runtime and local publication feature flags. Default remains evidence-only. The canonical runtime can prepare a candidate package using the existing three-receipt local workflow, but the Bridge claim gate continues to deny LOCAL_ONLY. Both queue claim and active-command revalidation check the publication flag; implementation commands require the exact publication grant. No live flag or approval was set.

## Independent local publication proof
Before a future claim can even be considered, the read-only verifier joins the terminal integrity-checked DAG and published candidate to all exact stored local commands. It checks hashes, pinned model identities, operation IDs, deadlines, owner grant, selected plan text and package publication digest. A changed receipt fails closed. Even verified simulated or live stored bytes do not themselves authorize claim, application, or release, and do not prove a measured production neuron delta. The Bridge claim remains disabled for LOCAL_ONLY.

## Receipt-preserving repair boundary
The legacy repair lane, exhausted-repair sweep and stale-candidate CI recovery no longer remove MAX2 receipt-backed plans or packages. A failed MAX2 mission reports `MAX2_REPAIR_REAUTHORIZATION_REQUIRED`; a Bridge failure pauses and revokes the existing grant using its normal CAS rather than silently switching engines. The original job and receipts remain available for a separately reviewed repair revision. This is a containment boundary, not a claim that automatic MAX2 repair generation is complete.

## Read-only repair revision evidence
A failed receipt-backed package can produce a bounded deterministic repair handoff containing the prior DAG and package digests, exact stored failure identity, prior journal digest, proposed review SHA and remaining repair budget. No model is invoked and no prior receipt is removed. CI/Council evidence is explicitly labeled as stored rather than freshly verified. A new review and owner grant are mandatory; creation/execution of a new repair revision is not yet enabled.

The publication proof retains the original bounded requested test list because Bridge replaces `tests_json` with executed test outcomes. Repair evidence rechecks the original publication digest against unchanged source bytes and the original request, rather than confusing test outcomes with the requested test manifest. Legacy packets lacking the manifest fail closed if their request can no longer be reconstructed from the current row.

An explicit read-only CI repair qualification now retrieves the exact canonical GitHub Actions run, verifies repository, branch, failed SHA and failure conclusion, checks protected-path equivalence for a descendant if required, and pins the current candidate head. The evidence is bound to the prior repair digest; no authority or model call is issued. Council and executed-test failure external adapters remain separate.

The CI qualification now also binds a complete bounded job/step failure list (not raw logs). A new read-only Teacher draft can be constructed using fresh Council evidence bound to the exact failure digest and SHA, actual pinned reads of the previous package paths, and the existing Teacher review contract. LOCAL_ONLY accepts only a supplied degraded, no-provider Council state and never invokes the legacy remote Council. The draft is not queued and does not create a new repair grant; that atomic transition remains separate.

A repeated repair review draft now produces the same request ID and integrity-checked portable Teacher handoff for the same failed job snapshot, fresh CI evidence, source scope and Council record. The repair scope is checked against the exact roadmap contract revision. Read-only answer inspection reconstructs the draft, matches packet digest, request and target SHA, and refuses rejected or altered answers. It deliberately does not authenticate the Teacher or authorize/queue a repair: those remain separate live gates.

## Legacy Teacher route containment
Receipt-backed MAX2 missions are no longer exported through the legacy public work-package route that directs an external Teacher to apply candidate code. The legacy Teacher outbox/reply mutators refuse such missions, and the legacy pending list excludes them. This preserves the prior review and receipt archive while the dedicated repair review path is qualified. Normal pre-cutover Teacher and MAX1 workflows remain unchanged.

## Explicit local focus for longer files
An approved Teacher request may carry `spec.local_focus` with schema `mel.max2.local-focus/v1`, exact candidateSha and two to four unique ranges `{path,startLine,endLine,excerptSha256}`. Each path must be in the inspected roadmap contract; both source and regression are required. The exact contiguous line bytes (joined by LF without an appended newline) must match the SHA-256. Planner and coder reconstruct these ranges at the pinned candidate SHA; the complete source is kept for exact edit validation, but only approved ranges enter the light prompt. Empty-search append is prohibited in focus mode. No automatic broadening, truncation or cloud fallback; oversized goal/plan still waits for decomposition.

## CI rerun isolation
Repair qualification reads jobs from the exact failed run attempt, validates every job's attempt, then rereads the workflow run to reject a concurrent rerun or changed conclusion. The attempt number is included in the repair proof digest. No raw logs, new grant or execution are involved.

## Optional cryptographic Teacher authentication
A separate read-only verifier accepts ES256/P-256 P1363 attestations of the exact reconstructed repair-answer digest, using only the explicitly configured server public JWK (`MEL_MAX2_REPAIR_TEACHER_PUBLIC_KEY_JWK`). Unknown/missing keys, malformed signatures, edited feedback and mismatched proofs fail closed. No trust key or signer is provisioned in production. This is a proposed authentication contract, not a deployment or authorization; no new repair queue or owner grant is issued.

## Candidate-only repair revision staging
A deterministic, signed repair revision can now archive the full prior job payload and build a clean candidate revision with an explicit repair marker. The internal staging function requires a separate disabled-by-default flag, exact owner control version, confirmed revision digest, paused MAX, no runtime lease or maintenance, and the canonical job CAS. It never grants execution. A bounded archive hash chain preserves all prior attempts; exceeding its storage bound fails closed. No owner endpoint or new repair grant is enabled yet.

## Authenticated repair staging route
The existing owner-authenticated autonomy API exposes a disabled-by-default POST `/api/gen2/autonomy/max2-repair` with `draft`, `preview` and `stage` actions. The preview returns only a revision marker and observed STOP/version, not the full archive. Stage requires exact explicit confirmation. No launch check or tick is invoked; the old grant remains revoked. The staging flag is not set in live configuration.

## Explicit local repair grant
The owner launch gate can accept a new LOCAL_ONLY repair cutover bound to `repairRevisionDigest` directly from explicit owner STOP in one control CAS. It rehashes the staged marker, signed feedback, request and bounded archive chain before issuing a grant and at subsequent runtime/command authorization checks. Initial grants cannot authorize a repair, and a repair cannot switch to METERED_CLOUD. A separate disabled-by-default `MEL_MAX2_REPAIR_RUNTIME_ENABLED` flag gates the API, runtime and Companion claim/revalidation. No live flag, launch, key, or repair execution has been enabled.

## Rejected code replay prevention
A staged repair is excluded from all legacy planner/Bridge entry points even before its new DAG exists. The repair candidate path does not reuse a prebuilt packet. It compares exact contract code bytes (ignoring order, test-only changes, and reason text) against all archived rejected revisions before publication or generated package reuse. The archive is verified again and identical failed code is refused.

## Signed repair source scope
Staged repairs bypass broad source discovery and re-read only the exact Teacher-reviewed existing files. Both planning and coder verify full SHA-256 and UTF-8 byte lengths. The request's bounded CI failure diagnostics enter the local planning prompt, VERIFY_EXISTING is forbidden for an observed failure, and old prepared packages are not selected for a repair. Overlarge repair sources remain fail-closed pending a separately signed focused repair contract.

## Repair staging compatibility
Staging requires a real owner STOP, not only a technical pause; the preview reports the same predicate. It refuses to archive metered missions into a local-only execution lane. Review drafts reject scopes above five files or source bytes beyond the current execution contract rather than producing an unusable signed repair.

## Focused repair review contract
The owner draft can optionally supply `localFocus` at the exact failed candidate SHA. Full signed inspection bytes remain bound to the repair revision; only the explicitly hashed excerpts enter planning and coding, and the same focus is reconstructed when verifying the Teacher's signed answer. Altering scope after signing is refused. No automatic focus selection, broadening or cloud fallback is introduced.

## Production LOCAL_ONLY capability enablement (2026-12-10)
The canonical top-level Wrangler vars now explicitly enable the MAX2 runtime and its local lane under the existing MAX2_ONLY selector. Preview is unchanged. This is capability enablement, not an owner launch or a per-mission cutover: existing owner STOP, exact launch SHA, Teacher review, runtime lease, model digest, consent and resource gates remain mandatory. No automatic release restart is authorized. The local publication and repair flags remain disabled pending physical qualification. MAX2_ONLY also vetoes direct MAX2 metered admission even without a request-scoped green-PC marker. The release proof's mode_selected field still describes the request marker only. Production qualification requires an exact deployed SHA and real Companion/Ollama receipts with zero remote inference, not configuration alone.

## Initial owner cutover draft
After the explicit owner launch and the exact LOCAL_ONLY Teacher approval, authenticated GET `/api/gen2/autonomy/max?job_id=<exact-job-id>` returns a read-only draft with the reviewed job, candidate and Worker SHA, Teacher request and observed eligible Windows device. It returns explicit WAIT codes if the launch, local Teacher review or strict light-profile admission is missing. It never writes D1 or schedules a tick. The incomplete draft deliberately has `confirm:false` and no fabricated safety digest or model manifests. The owner must independently review the safety evidence and exact Ollama model names/digests, supply the two distinct planning manifests and coder manifest plus the TTL, and explicitly confirm via the existing POST max endpoint. POST retains the canonical owner/lease/job CAS and all live execution fences. This is the API preparation step, not UI integration or physical qualification.

## Planning from a reviewed pair

Only new initial local requests with a reviewed code and test pair use planning version 6. It keeps the objective after the two inspected excerpts and groups the decision with the live checks in the instruction. When no check is available, it shows an explicit empty string before the roadmap and revision metadata. The validator still requires all nine fields. An implementation must leave live checks empty and every listed file must be inspected. A decision to verify existing behavior still needs evidence specific to the objective. The original version stays on previously issued requests and the repair format remains separate.

Run `node --test tests/gen2/max2-focused-planning.test.mjs tests/max2-local-plan-json.test.mjs`. A plan can satisfy its format and still be wrong. Compare the behavior against the original goal and run the regression against both versions.

## Initial local code and regression selection

New local roadmap requests can record `local_coder_prompt_version: 2`. Before Teacher review the runtime selects one existing code excerpt and one existing test excerpt on the same candidate. Both paths must belong to the current contract. The request binds the reviewed line ranges and their SHA-256 hashes. Historical and signed repair requests keep their original input. The planner and coder enforce the UTF-8 budget separately and retain the complete goal and selected plan. A stored receipt never authorizes another command.

The coder returns one exact replacement and one new assertion. The validator preserves the original tests, checks JavaScript syntax and rejects repeated assertions, including message-only differences. These checks establish proposal structure. Regression execution, independent review, exact-commit CI, live qualification and owner authorization remain separate requirements.

## Learning from a rejected local proposal

The runtime records at most one `MAX2_CODER_OBSERVATION` per observed local operation in Mentor memory. It rechecks the command result digest and runtime authorization. The record carries the contract revision, operation and model hashes, and a fixed validator category. It contains no model response or source. Its validation flag stays false even after a proposal parses successfully.

A later job with the same contract revision can include the category in its Teacher request. For a syntax or search failure an unambiguous return statement from the newly reviewed excerpt can guide the next exact edit. The instruction is fixed for that request. A changed memory row cannot alter an issued command. A missing memory read provides no suggestion. No inference is repeated, no weights are trained, and no new grant is issued by memory.

Run the focused checks with `node --test tests/gen2/max2-roadmap-coder.test.mjs tests/autonomy-implementation-planner.test.mjs`. Check [the model compatibility directive](WORKERS_AI_DEPRECATION_20261106.md) before changing model or routing configuration.
