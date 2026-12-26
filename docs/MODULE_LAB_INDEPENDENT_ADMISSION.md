# Module Lab: independent generation-admission evidence (v1)

The current endpoint `evolution.preflight` can verify an independent signed
record, after a fresh owner-only inspection of selected files at the server-pinned
deployed commit. It never consumes the record or starts a model or release.

## Server trust configuration

- `MODULE_LAB_AUTHORIZATION_STORE`: separate R2-compatible object binding
  supporting get() and streamed body/size. The verification code only reads.
  Configure provisioning/write access outside this Worker and its automation.
- `MODULE_LAB_AUTHORIZATION_PUBLIC_KEY_SPKI`: standard padded base64 of the
  DER SPKI P-256 public key. The private key must remain with the independent
  reviewer/signer; never deploy it to this Worker.
- Neither binding is configured by this change. A missing binding fails closed.
  A valid signature does not itself prove independent custody in production.

The client supplies only `goal`, `inspection_paths`, and `authorization_id`.
The store path is `module-lab/admission/v1/<grant_id>.json`. A grant ID and
module ID consist of 1–80 ASCII alphanumeric/underscore/hyphen characters,
starting alphanumeric. The canonical envelope is UTF-8 compact JSON with keys
`grant`, then `signature`. No whitespace, duplicate or additional keys.

## Wire protocol

The grant object uses these fields, in this order:

1. grant_id
2. key_sha256 (lowercase hex SHA-256 of DER SPKI)
3. owner
4. repository
5. branch
6. source_sha
7. goal_sha256 (UTF-8 normalized/trimmed goal)
8. inspection_sha256
9. execution_policy (DEFAULT or LOCAL_ONLY as determined by server preflight)
10. module_id
11. test_plan_sha256 (lowercase hex SHA-256 of the separately reviewed plan)
12. issued_at (integer Unix milliseconds)
13. expires_at (integer Unix milliseconds)

The inspection digest is SHA-256 of compact JSON UTF-8 array:
`["mel.module-lab.selected-files.v1",repository,branch,source_sha,scope,total_bytes,records]`.
Records are arrays `[path,blob_sha,bytes]` sorted lexically by path; scope is
SELECTED_FILES_ONLY. It binds the actual read receipt, not a claim of semantic review.

Sign compact JSON UTF-8 array starting with
`"mel.module-lab.generation-admission.v1"` followed by all 13 grant field
values in order. Signature algorithm ECDSA P-256 SHA-256, standard base64 of
the 64-byte IEEE P1363 (r||s) signature, not ASN.1 DER. Maximum record size
16 KiB; expiry must be in the future, issued_at no later than current time,
and expiry minus issue time must be positive and at most 15 minutes.

## Actual reviewed plan and one-use reservation

The grant's test_plan_sha256 is now checked against **the actual bytes** of
`module-lab/review-plan/v1/<test_plan_sha256>.json` in the same read-only
store. It is not enough to sign an opaque digest. Format is compact UTF-8
canonical JSON with keys in this order:

```json
{"schema":"mel.module-lab.reviewed-plan/v1","module_id":"example","source_sha":"<exact source SHA>","changes":[{"path":"src/modules/example.js","blob_sha":"<exact blob SHA>"}],"tests":[{"path":"tests/example.test.mjs","blob_sha":"<exact blob SHA>"}]}
```

All change and test entries must match the fresh selected-file inspection
receipt; duplicate paths, uninspected/different blobs, extra fields, shell
commands, noncanonical JSON, unknown source/module, missing/oversized plans
and digest mismatch are rejected. Version 1 intentionally accepts only
modifications of existing inspected module files and existing inspected
test files (maximum eight entries together). Creating a new file requires
an independently verified absence receipt and is not authorized by v1.
No code is executed by verifying a plan.

A separate **trusted-composition-only** function,
`reserveModuleLabAdmission`, can reserve the grant exactly once. It is not
a capability, API route, or automatic call from preflight. It requires:

- an explicit `MODULE_LAB_ADMISSION_RESERVATION_ENABLED=true` setting and
  separately provisioned `MODULE_LAB_ADMISSION_DB` D1 binding (no fallback
  to production DB; a binding equal to DB is refused);
- `scripts/sql/module-lab-admission-ledger.sql` applied **only** to this
  isolated DB by the independent operator, not a production migration;
- the server-pinned MEL_DEPLOYED_GIT_SHA, actual owner and fresh signed
  grant/source/plan verification again, not a caller-provided receipt;
- a fresh read of the production owner control, without migrations; pause,
  STOP, repair, missing/unknown control or changes during verification are
  refused;
- an independently provisioned singleton ledger control row with matching
  owner, source SHA, control version and SHA-256 of JSON.stringify of the
  exact stored CAS identity array, with enabled=1, paused=0,
  owner_stopped=0. Schema creates **no** enabled row.

One INSERT ... SELECT checks the ledger control and grant expiry inside the
same statement as the unique reservation. D1 uniqueness prevents concurrent
or later replays. A lost acknowledgement is UNCONFIRMED_DO_NOT_RETRY and
never authorizes retry or execution. No automatic migration, model call,
candidate, code mutation, or release.

## Isolated generation: dispatch and non-executable candidate bytes

The module entrypoint exports `reserveModuleLabAdmission`,
`generateReservedModuleLabCandidate` and `createModuleLabIsolatedGenerator`
for **trusted runtime composition only**. The preflight route and legacy
pipeline remain read-only/closed; there is no public generation endpoint.

- Coordinator additionally requires
  `MODULE_LAB_ISOLATED_GENERATION_ENABLED=true` and a private
  `MODULE_LAB_ISOLATED_GENERATOR.generateCandidate` binding. No cloud
  fallback, provider selection, shell command or Git write exists here.
- The independent service must compose its own pinned reader, read-only
  owner control DB, isolated ledger and read-only authorization store,
  `MODULE_LAB_ISOLATED_SERVICE_ENABLED=true` and a qualified local
  generation adapter honoring the supplied deadline/AbortSignal.
  Its factory independently re-verifies the signed grant, actual source
  bytes and plan, owner identity and expiry; it checks the exact request
  against its own read, then atomically transitions the durable claim
  from CLAIMED_NON_REPLAYABLE to DISPATCHED_NON_REPLAYABLE before the
  adapter call. Direct/replayed calls and changed bytes fail closed.
- The coordinator re-reads both controls after the claim and after service
  return. The service does the same before the local adapter invocation.
  During pending generation, coordinator and service re-read controls and
  the claim once per second, with no overlapping polls per participant.
  STOP, changed identity, unreadable/disabled control or grant expiry
  abort the signal and discard the result. The coordinator records a durable
  veto in the isolated generation revocations table before reporting a
  caller cancellation of a pending attempt (not remote termination). A delayed request without the
  signal cannot dispatch a revoked claim. An unavailable or unconfirmed veto
  is explicitly reported as uncertainty, never as permission to retry.
  The ledger schema must be applied only to the isolated database before use.
  The poll interval is not a guaranteed STOP latency (reads may be delayed);
  physical adapter cancellation, D1 quota/cost and isolation still require
  qualification. No production binding or flag is enabled.
  Both DBs are distinct; a STOP racing an already started inference
  cannot be made atomic across them. Stop detected after dispatch discards
  the result, does not replay, and never authorizes code application.
- Candidate output is accepted only as bounded UTF-8 bytes for the exact
  ordered reviewed change paths, no creation, edits to tests, extra fields
  or claimed approval, with at least one actual change. SHA-256 of each
  file and a canonical candidate manifest digest are computed; a confirmed
  ledger update records GENERATED_UNVERIFIED. The code bytes are returned
  only to trusted composition, not executed or written to Git. No result
  is issued on a lost acknowledgement; all such claims remain consumed.
- No binding, flag, DB migration or independent private key is deployed by
  this change. The new SQL table is additive in the isolated ledger only;
  do not apply this schema to production.

## Remaining release gates

VERIFIED_AWAITING_ATOMIC_ADMISSION and RESERVED_PENDING_EXECUTION_GATE
are non-executable. GENERATED_UNVERIFIED means only that bytes were
returned by the configured isolated generator and tied to the exact
reviewed input and one-shot claim. It is not a candidate commit, tests,
sandbox, security review, release approval or activation. The independent
service, private key custody/revocation, actual local model, STOP propagation
through the adapter and the separate release proof must be physically
qualified. The separate databases cannot atomically fence an already
started remote effect, and a timeout cannot prove that the local adapter
stopped; no automatic retry is permitted. Tests with disposable keys,
SQLite and an injected local generation fixture do not qualify production.


## Independent candidate qualification (read only, not a release grant)

`verifyModuleLabCandidateEvidence` is a private composition function, not an
HTTP route or Skill Registry capability. It requires an independently
provisioned `MODULE_LAB_QUALIFICATION_STORE` and
`MODULE_LAB_QUALIFICATION_PUBLIC_KEY_SPKI` (P-256 SPKI, standard base64).
The store must be distinct from the admission store; the public key must
differ from both the generation grant key and the current admission key.
These bindings are **not configured** by this change. Separate binding names
and unequal JavaScript objects/keys do not attest physical isolation or
independent operator custody. A trusted server-composed candidate reader
must pin the exact candidate SHA and repository, not read a moving branch.

The lookup is `module-lab/qualification/v1/<grant_id>.json`. A confirmed
GENERATED_UNVERIFIED row must match its original admission reservation
(proof, plan and owner-control hashes). The original admission envelope and
reviewed plan are loaded by their ledger digests; expiration of a generation
grant is not permission to generate again. The candidate's changed files are
read at the exact remotely verified candidate SHA and the Git blob identities,
file SHA-256 values and original candidate manifest digest are recomputed.
Approved test blobs must be byte-identical to the reviewed plan. No mutation.
The ledger receipt is read again after verification.

Canonical compact envelope: `{"proof":{...},"signature":"..."}`.
The proof keys in order are:

`grant_id,key_sha256,owner,module_id,repository,branch,source_sha,candidate_sha,candidate_digest,plan_sha256,reports,issued_at,expires_at`.

The signature covers the UTF-8 compact JSON array starting with
`mel.module-lab.candidate-qualification.v1` followed by the proof field
values in the order above. Each report descriptor is
`{"stage":"validation","sha256":"<lowercase hex digest>"}`; required stages
are ordered validation, tests, sandbox, security, provenance. Use ECDSA
P-256 SHA-256, standard base64 of the raw 64-byte P1363 signature. Proof
validity is at most 15 minutes. Unknown fields, duplicate JSON keys,
unverified readers, lost/mutated ledger rows and revoked/missing configured
trust are refused.

Each report is loaded at
`module-lab/qualification-report/v1/<sha256>.json`; exact bytes must hash to
the signed descriptor. The required canonical report keys are
`schema,stage,candidate_sha,plan_sha256,run_id,status,details`, with schema
`mel.module-lab.qualification-report/v1` and status PASS. Details in order:

- validation: `syntax_passed=true,imports_passed=true`
- tests: `test_blobs` (ordered reviewed plan tests), `tests_run` positive
  integer at least the number of test files, `tests_failed=0,tests_skipped=0`
- sandbox: `isolated=true,production_mutation=false,external_network=false`
- security: `blocking_findings=0,secrets_exposed=false`
- provenance: `parent_sha` equal to source SHA, `complete_diff=true`,
  `changed_paths` equal to the changed candidate paths in reviewed plan order

The verifier actually reads report bytes and candidate/test bytes, validates
their identities and the independent signature. The execution, security and
complete-diff statements in the reports are still attestations by the
qualified signer, **not** tests executed or a full repository diff performed
by this verifier. No actual provider, CI or release qualification is
claimed by the fixture tests. No release authorization schema, registry
write, activation, rollout or release route is introduced. The resulting
`CANDIDATE_EVIDENCE_VERIFIED_RELEASE_UNPROVEN` has
`activation_allowed=false,release_allowed=false,registry_write_allowed=false`.
Actual independent report production, physical trust/custody and revocation,
a separate exact-release authorization and atomic enforcement remain open.

## Independent release evidence (private, read-only)

A separate release signer and isolated MODULE_LAB_RELEASE_STORE are required,
distinct from both admission and qualification. Configure
MODULE_LAB_RELEASE_PUBLIC_KEY_SPKI, MODULE_LAB_RELEASE_REPOSITORY and a
read-only MODULE_LAB_RELEASE_GITHUB_TOKEN (Actions read access only).
No production binding, token or public route is added here.

At module-lab/release/v1/<grantId>.json the canonical compact JSON envelope
contains proof and signature. The signed array starts with
mel.module-lab.registry-release-evidence.v1, followed by values in this order:

grant_id, key_sha256, owner, module_id, repository, source_sha, candidate_sha,
candidate_digest, plan_sha256, qualification_sha256, release_branch,
workflow_sha, run_id, run_attempt, owner_plan_id, registry_intent,
issued_at, expires_at.

The encoding and P-256 signature format are the same as qualification.
The proof is valid for a maximum of 15 minutes. registry_intent must be
REGISTER_ONLY. The candidate must equal the server-configured
MEL_DEPLOYED_GIT_SHA, not a requester-supplied value. This pin is not a
network observation of every production instance.

The verifier recomputes independent candidate evidence before and after
reading GitHub Actions metadata on the fixed GitHub API host, with redirects
refused. The run must be the canonical deploy-cloudflare-release.yml on main,
explicitly dispatched and triggered by the repository owner, completed and
successful at the exact signed workflow SHA and attempt. The canonical
display title must bind owner plan ID, candidate SHA, release branch and the
standard manual production mode (d0a0s0b0m0o0p1); other modes are refused.
The exact attempt must provide a complete jobs page, successful deploy job,
approval, rollback capture, backup, exact deploy, HTTP verification and
autonomy evidence steps in order, rollback skipped, and successful
post-release-health-gate / summary reporting exact proof outcomes.
The release proof bytes and server pin must remain unchanged.

This is read-only evidence validation, not a registry transaction or a
deployment authorization. The result
RELEASE_EVIDENCE_VERIFIED_AWAITING_ATOMIC_REGISTRY_GATE leaves activation,
release and registry writes false. Real signer custody, CI execution against
the live service, production pin attestation and atomic registry enforcement
remain necessary. Fixture tests use signed local records and simulated
GitHub responses; they do not prove a live deployment.

## Atomic inert registry admission

The isolated ledger SQL additionally defines module_lab_registry_control and
module_lab_registry_receipts. Apply this only to the independently
provisioned MODULE_LAB_ADMISSION_DB. No control row is seeded. The post-release
control has the candidate SHA (not its parent source SHA) and exact current
owner-control version and digest. A private operator-controlled composition
requires MODULE_LAB_REGISTRY_ADMISSION_ENABLED=true and a distinct production
owner DB for read-only owner control checks. No flag or binding is provisioned
by this change.

registerModuleLabInertReceipt takes the grant ID and trusted server reader,
not a caller-generated receipt. It recomputes the signed release/qualification
evidence, checks the live owner control before and after the network reads,
and inserts a REGISTERED_INERT row with exact source/candidate/plan, proof
digests, run attempt and current owner-control identity. One SQL statement
requires the matching durable generation claim and admission receipt, the
enabled/unpaused isolated registry control and nonexpired release AND
qualification evidence at database time. Unique constraints on grant, release
proof and repository/module/candidate prevent replay. A lost acknowledgement
must not trigger an automatic retry. No state transition makes this row active.

The transaction is atomic within the isolated ledger only: production STOP,
remote proof revocation or a release changing after the check cannot be made
atomic across independent databases, object storage and GitHub. The receipt is
therefore inert and never authorizes production registration, verification,
activation or rollout. The production Skill Registry remains fail-closed.
Qualified control synchronization, independent custody/revocation, actual
production registry integration and later independently authorized activation
are still open. SQLite recipes demonstrate the isolated transaction and
concurrent refusal, not physical provisioning or a live deployment.

## Production Skill Registry prerequisites

The legacy in-process SkillRegistryEvidenceBridge Module Lab entrypoints
reject registerModuleCandidate and verifyModuleRelease before any write, even
when every caller-supplied historical stage/approval flag is positive.
inspectHistoricalModuleCandidate retains the historical consistency checks
as a read-only diagnostic; it returns no stage summary as trusted proof.
Existing snapshots remain readable; LearningEngine behavior is unchanged.

D1SkillRegistryStore now uses an exact compare-and-swap on the previously
loaded snapshot (schema, original JSON bytes, checksum and revision).
A fresh store can create only an absent registry, not blindly replace one.
One store belongs to one restored mutable registry; a second load, concurrent
operation on that store, stale revision, or uncertain acknowledgement
requires a new store and restore. There is deliberately no automatic retry
or merge; the caller must reconcile its intended changes against the latest
snapshot. Existing snapshot schema and historic entries are not migrated or
deleted. The revision is monotonically advanced on confirmed writes.
SQLite tests cover concurrent writers, initial creation races, tampering
and lost acknowledgement.

The isolated receipt still does not declare a signed capability list, skill
display name or version. Do not synthesize these or accept them from caller
metadata to create a production skill. A separately bound registry manifest,
qualified live trust and a STOP-aware production registry write path are
necessary before enabling either public Module Lab mutating capability.
The CAS is an incremental prerequisite, not authorization or activation.

## Reviewed manifest and private production candidate registration

The manifest is a changed file in the exact reviewed candidate set:
src/modules/<module_id>.registry.json. It must already be a reviewed source
path (the current admission protocol cannot introduce brand-new paths).
Use compact canonical UTF-8 JSON with these fields in order:
schema, module_id, skill_id, name, version, capabilities. Required schema
mel.module-lab.registry-manifest/v1; module_id is lowercase alphanumeric
with optional hyphens; skill_id is module.<module_id>; capabilities are a
nonempty sorted unique list of lower-case dotted IDs under that skill's
namespace. Version is a three-component numeric version, without leading
zeroes or a prerelease suffix. The name is bounded, trimmed and contains
no control/format characters. Unknown fields and duplicate JSON keys are
refused. These conservative namespace and version rules are intentional.

The release signature already authenticates the candidate digest. The
qualification verifier exposes the exact verified file digests, including
the manifest path, content SHA-256, Git blob SHA and changed indicator.
verifyModuleLabRegistryManifest reads the manifest again at the exact
candidate SHA and checks both digests before parsing. It never uses caller
metadata and does not issue write or activation authorization.

registerModuleLabProductionCandidate is private and defaults to disabled.
It requires MODULE_LAB_PRODUCTION_REGISTRY_ENABLED=true as well as the
isolated registry admission flag, owner, fresh release + manifest evidence,
the matching unexpired inert receipt and isolated STOP fence. No flag, key,
route or production binding is added. Only the system registry is supported.
The candidate record is derived solely from the manifest, not caller fields.
Foreign namespace collisions, repeated grant/release or version are refused.
Activation maps and previous records are unchanged. The production D1
snapshot CAS checks the exact owner STOP row and combined proof expiry in
the same SQL INSERT or UPDATE. A lost acknowledgement must be reconciled,
not retried. No verified record or activation path is added.

The owner STOP in production and production snapshot share one SQL
linearization point. The isolated ledger, remote proof stores and current
deployment across instances do not: late revocation cannot be made atomic
across those systems. The only possible effect here is an inactive candidate
record. The public capabilities remain fail-closed. Actual independent signer
custody, real manifest generation/qualification, live trust, deployment pin
attestation, physical validation and independently authorized verification
and activation remain necessary. Tests use disposable SQLite, signed fixtures
and simulated GitHub metadata; no production DB is touched.

## Separate registry verification and activation authorization

REGISTER_ONLY cannot activate a skill. A fourth P-256 signer and separate
MODULE_LAB_ACTIVATION_STORE are required, distinct from admission,
qualification and release trust. The server requires the explicit
MODULE_LAB_ACTIVATION_ENABLED=true in addition to the prior private flags.
No flag, signer, binding, public capability or operational route is
provisioned. The private composition must supply the actual CapabilityBus
instance for the pinned deployment, not a requester-supplied descriptor.

inspectModuleLabActivationContext recomputes all release/manifest evidence,
checks the isolated inert receipt, exact owner control and persisted
candidate against the deterministic manifest projection. It refuses any
missing, disabled, unavailable, wrong-version or invalid-contract capability.
It returns a signing scope only, not permission. The canonical full
descriptors are hashed as JSON with recursively sorted object keys (array
order preserved); each handler must exist. No healthcheck, provider or
capability is invoked. This demonstrates registry/bus metadata identity,
not physical execution, code provenance of each handler or live health.

The signer stores a compact canonical envelope {proof,signature} at
module-lab/activation/v1/<grantId>.json. Signed array domain:
mel.module-lab.registry-activation.v1, followed by values in this order:

grant_id, key_sha256, owner, repository, module_id, candidate_sha,
manifest_sha256, release_proof_sha256, candidate_record_sha256,
runtime_contracts_sha256, verified_version, expected_active_version,
owner_control_version, owner_control_sha256, intent, issued_at, expires_at.

The candidate record hash uses the same canonical JSON rule. Intent must be
VERIFY_AND_ACTIVATE. The immutable verified version is the manifest version
plus "-verified"; expected_active_version is the exact current active pointer
or null. A previous active version, when present, must already have the
independent Module Lab lineage. The authorization is valid at most 15 minutes
and no longer than the existing release, qualification and inert receipt.
Use the same canonical raw P1363 signature format as prior proofs.

activateModuleLabProductionCandidate revalidates the scope, signer, exact
candidate, runtime contracts and isolated receipt; it rereads the activation
record and compares runtime handler identity and owner STOP before the SQL
write. It appends a distinct verified immutable record and moves its pointer
in one production registry snapshot CAS, fenced by the exact production
STOP control and earliest expiry. A repeat grant/version or uncertain
acknowledgement never retries or rewrites; the original candidate remains
unchanged. Activation metadata records authorization at commit, not ongoing
execution permission. No handler dispatch, code deployment or public bus
activation is performed by this function.

The production STOP row and registry CAS share one SQL linearization point.
The independent proof stores, isolated ledger, in-memory bus and deployed
instances do not. This is a private registry pointer transition recipe,
not qualification of live physical runtime dispatch, continuous revocation
or rollback. Real signer custody, runtime composition, handler qualification
and end-to-end/physical validation remain open. Local tests use real SQLite,
actual cryptographic signatures and fixture bus handlers that are never
called, with simulated GitHub responses. No production service is touched.

### Transport d'appel borné (qualification isolée)

Le coordinateur borne également l'attente du service de génération par l'expiration signée, l'annulation de l'appelant et la relecture des contrôles propriétaire/ledger. Le signal est passé au service privé en second argument local, sans modifier l'enveloppe de preuve. Pendant l'attente seules les étapes CLAIMED_NON_REPLAYABLE ou DISPATCHED_NON_REPLAYABLE sont admises ; aucune réponse tardive n'est acceptée ni aucun claim réutilisé par un nouvel appel. Le signal est coopératif : un transport ou un service qui l'ignore peut continuer, et le claim déjà consommé peut rester CLAIMED ou DISPATCHED ; ce n'est pas une preuve d'arrêt physique ni une révocation atomique d'un dispatch distant. Ne pas configurer de binding réel avant qualification du transport et de la garde de contrôle. Trois régressions SQLite vérifient la sortie bornée même avec un transport muet, sans modèle ni déploiement.
