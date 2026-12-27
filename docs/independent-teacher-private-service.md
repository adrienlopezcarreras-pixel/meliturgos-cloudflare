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

## ChatGPT via Companion — selected private reviewer

The owner selected ChatGPT via Companion on 2026-12-27. The existing private
Teacher endpoint can select the Companion relay adapter instead of its generic
review callback. It is not an ordinary owner consultation. Explicit operator
configuration is required:

- `MEL_COMPANION_TEACHER_ENABLED=true`
- `MEL_COMPANION_TEACHER_SERVICE`: private authenticated binding to the separately
  operated Companion review relay, with fixed POST
  `https://companion-teacher.internal/v1/review`. No public or alternate URL.
- `MEL_COMPANION_TEACHER_PUBLIC_JWK` and `MEL_COMPANION_TEACHER_KEY_SHA256`:
  out-of-band public P-256 relay attestation key, **different** from the final
  independent Teacher signer. The relay never receives the final signing key.
- `MEL_COMPANION_TEACHER_OAUTH_ISSUER`, `MEL_COMPANION_TEACHER_OAUTH_AUDIENCE`,
  `MEL_COMPANION_TEACHER_OAUTH_SUBJECT`: exact expected reviewer OAuth identity
  values. The dedicated scope contract is `mel:teacher:review`, not Windows
  status/control/PowerShell and not the full MEL CapabilityBus scope.

The relay must independently authenticate the private caller and actual
reviewer, validate current consent, token issuer/audience/subject/scope,
expiry/revocation, perform an actual ChatGPT review using read-only pinned
Git access, verify every manifest blob, and attest the actual result.
It must not sign a reply from the generic owner advisory queue, a local
fixture, or an arbitrary client-provided identity. Its signed JSON reply
uses the exact fields and canonical tuple in
`src/teachers/companion-teacher-review.js`. The client sends only repository,
branch, SHA, verified file paths/blob SHA/byte counts and request correlation;
no raw source, bearer token, Windows permission, or release grant is sent
through this binding. The adapter verifies the manifest digest, response
identity, scope, fresh lifetime and relay signature, then the existing
independent endpoint rechecks authority and signs its own review tuple.
The complete signed relay assertion is preserved as the outer ledger evidence.
An enabled but absent/invalid relay fails closed; the generic callback is not
called as fallback. Trust changes or STOP refuse the result; already started
effects cannot be undone. The durable outer claim is never replayed.

**Remaining operational work:** The binding, narrowly scoped OAuth issuer/client,
review relay, actual ChatGPT connection and independently controlled
keys are NOT provisioned by this patch. The OAuth assertion is verified as a
signed statement of the trusted relay, not as direct OAuth token introspection.
The actual relay must qualify that upstream authentication separately.
This is the bounded synchronous response leg; a pending interactive review
returns a refusal (20-second adapter cap, within the 25-second private
endpoint cap). Do not extend the deadline or retry the claim to simulate an
interactive review. A separately authorized durable asynchronous dispatch /
completion protocol is needed for conversations exceeding that deadline.
Keep flags off until the full real path is configured and qualified. The
isolated integration tests exercise separate actual ephemeral P-256 signatures,
SQLite and Request/Response with a simulated relay and Git; they are not an
external ChatGPT or real OAuth qualification.
