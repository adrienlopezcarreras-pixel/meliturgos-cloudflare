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

## Remaining release gates

VERIFIED_AWAITING_ATOMIC_ADMISSION and RESERVED_PENDING_EXECUTION_GATE
are explicitly non-executable. The owner control and separate D1 ledger
cannot commit atomically across the two database boundaries. A concurrent
production STOP may race the reservation but cannot authorize a dispatch.
Before any generation or external effect, a real trusted runtime must
recheck exact control/STOP, reservation and execution permit, bind the
actual generation output/candidate/release proof to the exact source and
artifact identities, and qualify independent key custody/revocation,
sandbox, tests and activation. No runtime flag or DB is configured in this
change. Tests with locally generated disposable keys and SQLite are not
production qualification.
