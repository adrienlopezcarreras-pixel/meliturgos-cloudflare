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
  an otherwise approved task fail. Cost-related incidents are classified
  WAIT_OWNER_COST_REPORT: the existing authority system continues to own any
  cost decision. This change does not add a new payment or consultation path.

## Corpus and daily eligibility
- Review each incident independently, using verified before/after evidence and
  synthetic original examples only; no raw chats or logs.
- The historical index is a metadata-only inventory: 1,552 PRs and 30 issues,
  not a labeled or exhaustive training corpus.
- build-mimo-feedback-bundle.py prepare pins the existing reviewed seed, eval,
  holdout and additions, refuses duplicates/leakage and outputs an unapproved
  draft. Independent review must inspect exact bytes, proofs, privacy,
  licenses and Kaggle destination; authorize verifies a separately pinned
  reviewer public key and signature. Keep the signer separate from the
  proposer, and configure the trusted key pin out of band.
- Eligibility requires a reviewed private Kaggle dataset version, a new bundle,
  at least 20 new reviewed examples by default, verified free GPU quota, owner
  opt-in, no active run, and at least 24h since last run. This pure decision
  contract is NOT yet connected to a production dispatcher. Never rely on
  unverified caller-provided flags or on a self-generated reviewer key.
- Existing legacy GPU heartbeat remains fenced for MiMo. No Windows LoRA,
  no paid compute, no background upload, no automatic adapter activation.

## Integration gates before autonomous training can be claimed
1. Exact integrated candidate CI and runtime/authority smoke.
2. Independent Teacher signer configured and review/approval ingestion tested.
3. Private Kaggle version upload with exact scoped authorization and verified
   free quota, a dedicated idempotent scheduler and observed launch/stop.
4. Qualified multi-step training and independent blind held-out comparison;
   no regression before separately authorized promotion. The T4 experiment
   at #4426 proves one optimizer update, not multi-step training quality.
