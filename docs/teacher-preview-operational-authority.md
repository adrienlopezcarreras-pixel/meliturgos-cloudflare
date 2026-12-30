# Teacher Preview operational authority (qualification only)

This is an isolated private authority adapter, not production admission, not
an owner consent receipt and not a live Teacher activation. It deliberately
does not modify the existing production MAX/MEL STOP state. A separate
explicit Preview admission is required AND the real canonical owner STOP
projection must admit the same exact control revision. No service binding =
no admission. The named projection must be deployed in the canonical MEL
Worker before a live test; this change does not authorize that deployment.

- Provision a **new dedicated D1 store** (no production DB or shared review
  store), apply `scripts/sql/teacher-preview-authority.sql`, and verify it is
  empty. Do not reuse the former pre-global-STOP schema; it cannot admit. Empty, disabled, unavailable, malformed and expired states deny.
- The named `TeacherPreviewAuthority` WorkerEntrypoint provides only
  `getTeacherEpoch` and `authorizeTeacherPrivate`. Both default and named
  HTTP fetch surfaces return 404. The adapter only reads D1, beginning a new
  first-primary session for each read; it has no mutation RPC. Before an
  allow decision, re-read both independent authorities on their primaries,
  compare the same canonical revision and Preview event, and re-check expiry
  and configuration. This detects changes observed during the first reads;
  it is not a distributed transaction. Keep effect-level authorization and
  epoch checks. Account for the additional reads in the zero-cost runtime
  qualification before enabling the isolated services.
- Bind it privately to the relay as
  `MEL_COMPANION_TEACHER_RELAY_AUTHORITY`, and the isolated independent
  reviewer as `MEL_INDEPENDENT_TEACHER_PREVIEW_AUTHORITY`. Bind the exact
  canonical MEL named `TeacherGlobalStop` entrypoint to the authority as
  `MEL_TEACHER_AUTHORITY_GLOBAL_STOP`; no public GET fallback and no direct
  Preview binding to production DB. The named entrypoint reads the canonical
  control row from the D1 primary; it never migrates or writes.
- Pin repository, **candidate/teacher-preview-…** branch and full immutable target SHA
  through `MEL_TEACHER_AUTHORITY_REPOSITORY`,
  `MEL_TEACHER_AUTHORITY_BRANCH`, `MEL_TEACHER_AUTHORITY_TARGET_SHA`. Set
  `MEL_TEACHER_AUTHORITY_ENABLED` to false until review complete. The
  separate exact request ID/digest is supplied only by the authenticated
  owner operator via the isolated D1 console when expressly admitting the
  real request. Pin both the current owner_control_version and exact control
  revision returned by the named global STOP entrypoint when explicitly
  admitting. STOP or any canonical row change invalidates that grant even
  after resume; no automatic transfer. Never insert an ACTIVE row to make an automated test pass.
- Each owner event is append-only, with an auto-increment sequence. STOP or
  expiry denies; a fresh explicitly admitted event creates a different
  epoch. An ACTIVE admission lasts at most 15 minutes; no previous event is
  consulted. STOP does not need a private key or an active OAuth grant.
  The owner can append a STOPPED event through the private D1 console:
  `INSERT INTO teacher_preview_authority_event(state,admitted_at) VALUES('STOPPED',unixepoch()*1000);`
- The named `IndependentTeacherPreview` entrypoint accepts only the async
  private dispatch/complete route and delegates to the canonical independent
  endpoint. Its separate RPC binding
  `MEL_INDEPENDENT_TEACHER_PREVIEW_SIGNER.signIndependentTeacherReceipt`
  is mandatory; no default signing key. Relay and independent signer must
  be operated with distinct private keys and separately verified signing
  identities. This code does not establish that physical separation.
- Keep public access/routes off for these private Workers. Do not bind a
  write-capable production service, do not enable MAX3 or generation, and
  do not infer release consent from a Teacher verdict.

Local SQLite tests check absence/default denial, exact request identity,
primary read use, STOP and rearm across two independent DB connections,
expiry/future events, immutable history, unavailable DB and trust drift.
Cloudflare runtime, actual owner authorization and global STOP integration
remain qualification gates; an isolated test is not a real OAuth review.
