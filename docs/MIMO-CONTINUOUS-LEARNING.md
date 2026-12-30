# MiMo — continuous feedback, private Kaggle qualification

This change builds on the frozen 6d213d3 candidate and the T4 optimizer
correction in #4426. It is not a production activation or a GPU scheduler.

## Runtime
- The MiMo profile captures archived unsuccessful/uncertain chat responses,
  negative feedback, failed tools and GPT advice. MAX3 attempts and exact
  CI-observed correction candidates are recorded in the existing mentor ledger.
- An observation is never a Teacher lesson. Pending records contain references,
  reason codes and hashes, not prompt/response bodies. They are excluded from
  trusted recall even if their evidence is damaged.
- Read queue: authenticated GET /api/learning/lora/mimo/feedback?limit=50.
  The original private archive is the evidence source, not this queue.
- Learning cannot grant authority, remove STOP, authorize purchases, or make
  an otherwise approved task fail. Monetary tool blocks produce a scoped cost report with an explicitly unknown
  amount, no expense authority and no global stop; the existing authority system
  continues to own any cost decision. No new payment or consultation path.

## Corpus and daily eligibility
- Review each incident independently, using verified before/after evidence and
  synthetic original examples only; no raw chats or logs. Authenticated POST
  /api/learning/lora/mimo/review accepts only exact evidence-bound P-256 Teacher
  signatures pinned via MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_B64 and
  MEL_MIMO_FEEDBACK_REVIEW_PUBLIC_KEY_SHA256 (SHA-256 of DER SPKI). The canonical
  JSON payload plus raw 64-byte ECDSA signature are recorded append-only.
  Authenticated GET /api/learning/lora/mimo/reviewed re-verifies signature and
  source, returns bounded private-draft JSONL for the offline packager. This
  separate receipt does not authorize corpus transfer or training.
- The historical index is a metadata-only inventory: 1,552 PRs and 30 issues,
  not a labeled or exhaustive training corpus.
- build-mimo-feedback-bundle.py prepare pins the existing reviewed seed, eval,
  holdout and additions, refuses duplicates/leakage and outputs an unapproved
  draft. Independent review must inspect exact bytes, proofs, privacy,
  licenses and Kaggle destination; authorize verifies a separately pinned
  reviewer public key and signature. Keep the signer separate from the
  proposer, and configure the trusted key pin out of band.
- Hourly Worker maintenance automatically stages at most one daily private
  draft after at least 20 new signed reviews, honoring STOP and deduplicating
  across batches. GET /api/learning/lora/mimo/daily-draft (optionally draft_id)
  reconstructs the exact JSONL only after re-verifying all source signatures and
  the sealed digest. No external upload or GPU launch is performed.
- Eligibility requires a reviewed private Kaggle dataset version, a new bundle,
  at least 20 new reviewed examples by default, verified free GPU quota, owner
  opt-in, no active run and at least 24h since the last reservation.
  The legacy heartbeat stays fenced. Windows training, paid compute,
  background dataset upload and automatic promotion remain excluded.

## Private reviewed cycle

The dedicated workflow `mimo-kaggle-reviewed.yml` is disabled by default.
It checks eligibility at 04:37 UTC or by manual dispatch on the pinned main
commit. Its schedule is an opportunity to submit one authorized experiment,
never a guarantee of daily training. Missing configuration must leave ordinary
MEL requests and the Teacher queue available.

1. Complete [independent review](MIMO-TEACHER-PRIVATE-REVIEW.md). Keep owner
   authentication, the Teacher Preview OAuth client, the P-256 lesson key and
   the separate bundle reviewer distinct. Never treat a GPT answer or an
   error message as a signed correction. Use the exact UTF-8 bytes of
   `lessons_jsonl`, including final LF, from the approved daily draft.
2. Run the existing private packager and independent authorization. Reserve
   a lowercase owner and slug. Reconcile rejected batches against their source
   and prepare new reviewed corrections if necessary. Do not edit sealed
   drafts, weaken duplicate filters or remove the external holdout.
   Only an explicitly authorized private dataset version containing exactly
   `train.jsonl`, `eval.jsonl` and `manifest.json` is eligible. Keep the
   lineage, approvals, holdout and key material outside the training mount.
3. Before any activation, provision the additive ledger in
   `scripts/sql/mimo-kaggle-cycles.sql` under the normal migration procedure.
   Configure the Worker with the canonical MEL_GITHUB_REPOSITORY, MiMo
   profile and signed draft review pins. Bind MEL_MIMO_KAGGLE_OWNER,
   MEL_MIMO_KAGGLE_SOURCE_SHA (exact main HEAD) and
   MEL_MIMO_KAGGLE_BUNDLE_KEY_SHA256 (sha256: of PEM bytes) independently in
   the Worker and GitHub variables. Enable MEL_MIMO_KAGGLE_ENABLED in both
   only after qualification. Only set MEL_MIMO_KAGGLE_ZERO_COST_CONFIRMED
   in GitHub variables if runner minutes and the private T4 job are covered
   with zero additional cost. A quota observation alone cannot attest billing.
4. Use protected GitHub environment `preview` for the runner secrets.
   The Worker target is the canonical internal route, never the Teacher
   Preview relay. Store the dedicated KAGGLE_API_TOKEN only there, alongside
   MIMO_DRAFT_ID, MIMO_APPROVAL_SHA256 (sha256: of the exact request) and
   standard base64 MIMO_REQUEST_B64, MIMO_SIGNATURE_B64 and
   MIMO_BUNDLE_PUBLIC_PEM_B64 for the existing packager request, detached
   approval and pinned public key. No signing key belongs on this runner.
   Review the protected variables and issuer before enabling the job.
5. The runner checks signature, account, private version, three ZIP digests
   and free GPU quota. OIDC is scoped to the repository, workflow, first
   attempt, protected environment, exact main revision and allowed event.
   The Worker reconstructs the signed draft and locks the reservation in D1.
   The runner rechecks the private version, quota, remote name availability
   and both kernel files before a single short-lived claim. The claim checks
   owner state and maintenance again. The provider has no atomic create-only
   operation. A STOP after this last check cannot recall an in-flight call.
   Observe a submitted run in Kaggle and cancel there if required.
6. Treat a timeout or unknown response as unresolved. Keep RESERVED, CLAIMED
   or SUBMITTED locked until the owner reconciles the exact run, private
   kernel ID and version against provider evidence. Never retry a submission
   on an uncertain acknowledgement. COMPLETE records a provider observation
   only. Independently check the training artifacts, holdout, runtime and
   cost before considering a separate promotion or activation.
   Retain the numeric kernel ID and version from the push receipt. Poll
   that version and check the metadata of the private kernel before
   recording a terminal state. These two reads are separate. Missing or
   conflicting evidence keeps the reservation locked for reconciliation.
   Never push again to resolve an ambiguous acknowledgement.

## Integration gates

The offline tests use disposable signatures, a synthetic GitHub identity,
local D1 and a simulated provider. They do not prove external OAuth, issuer
provisioning or a live scheduled submission. An interactive private T4
experiment on the reviewed seed is separate from the signed daily pipeline.
Keep promotion closed pending independent review and blind comparison,
the exact candidate CI, real authority tests and explicit release approval.
