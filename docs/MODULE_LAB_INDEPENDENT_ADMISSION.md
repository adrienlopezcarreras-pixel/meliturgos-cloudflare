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

## Remaining release gates

VERIFIED_AWAITING_ATOMIC_ADMISSION is informational only. The next steps
must bind the **actual** reviewed plan bytes and permitted mutations to the
grant, reserve its identity atomically with a durable one-use receipt (do not
retry an ambiguous side effect), bind generation and candidate/release proof
to exact source and artifact identities, and qualify independent key custody,
revocation, STOP/pause, execution isolation, tests, security and activation.
Do not connect verification alone to a mutating adapter or enable any runtime
flag. Tests with locally generated disposable keys are not production
qualification.
