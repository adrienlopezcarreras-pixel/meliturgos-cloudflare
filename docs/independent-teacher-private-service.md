# Private independent Teacher service

The endpoint is a composition root, not a deployed Teacher or public route.
It implements the exact `private service.fetch` protocol in
`src/teachers/independent-teacher-exchange.js`, with no default reviewer or signing key.

## Independent service operator requirements

- Run outside the client/MEL authority and provision its own private caller-authenticated
  service binding. Never mount this handler on a public router.
- Explicitly set `MEL_INDEPENDENT_TEACHER_SERVICE_ENABLED=true` only after
  independent operator authorization. Set the exact repository and candidate branch
  (`MEL_GITHUB_REPOSITORY`, `MEL_GITHUB_BRANCH`); use a separate read-only Git
  credential where private Git access is required.
- Provision its own D1-compatible ledger using
  `scripts/sql/independent-teacher-review-ledger.sql` and bind it as
  `MEL_INDEPENDENT_TEACHER_REVIEW_DB`. Do not share write access with MEL or
  the client. Secure retention/access to the stored review evidence.
- Independently provision the P-256 signer. Configure public JWK and matching
  identity pin in both service and verifier out of band. Do not copy private keys
  into the endpoint environment or the client.
- Supply `authorize({request, identity, signal})` which checks actual private
  caller identity and current operational permission, returning only literal true
  when permitted. A constant-true callback or a caller-provided identity is not
  acceptable outside a fixture.
- Supply `review({identity,candidate,inspection,signal})` which independently
  reads the exact pinned source via authorized read-only access, runs the actual
  external Teacher, and returns a verdict, short feedback and actual evidence
  (nonempty text, <=64 KiB, no secrets or unneeded source). The supplied metadata
  has been independently verified, but is not itself model inference.
- Supply `sign({bytes,identity,signal})` which signs the fixed review tuple
  with the independent P-256 key, returns canonical base64 IEEE-P1363 signature,
  and never exports its private key.

`createIndependentTeacherPrivateEndpoint({env,authorize,review,sign})` returns
a fetch handler for exactly POST https://teacher.internal/v1/review. The input
body digest, request identifiers, branch, pinned Git head and actual blob hashes
are checked before admission. An atomic durable request ID claim precedes review.
Duplicates, including concurrent duplicates, never dispatch or return a prior
receipt. Failed/ambiguous claims are never automatically released or replayed.
A fresh separately authorized request is necessary after operator reconciliation.
Authority and configuration are rechecked around effects; abort/deadline refuses
a response even if a callback ignores the signal (it cannot undo that callback's
already started effect). No activation, development or release grant is returned.
The result is signed and verified locally, then evidence and receipt digests
are durably stored before responding. If storage/response is ambiguous, no retry.

## Qualification

The targeted tests use real Node Request/Response, SQLite SQL execution and real
P-256 signatures. Git and reviewer responses/credentials are controlled fixtures;
no externally authorized Teacher, Cloudflare binding/D1, Windows or production
inference is asserted. Global network calls are denied by the test preload.
The real external service binding, credentials, actual reviewer and independently
controlled signer remain an operational prerequisite; no deployment or activation
is performed by this change.
