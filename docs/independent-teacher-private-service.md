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
The synchronous response leg still refuses pending replies. The opt-in
asynchronous protocol below supports a separate bounded dispatch and
completion call without extending either HTTP deadline.
Keep flags off until the full real path is configured and qualified. The
isolated integration tests exercise separate actual ephemeral P-256 signatures,
SQLite and Request/Response with a simulated relay and Git; they are not an
external ChatGPT or real OAuth qualification.


## Durable asynchronous protocol (opt-in)

Client server jobs set `MEL_INDEPENDENT_TEACHER_ASYNC_ENABLED=true` and bind a
server-only D1-compatible client request store
`MEL_INDEPENDENT_TEACHER_ASYNC_REQUEST_DB` migrated with
`scripts/sql/independent-teacher-async-client.sql`. A server job must have
an immutable ID, candidate branch and exact `optional_context.target_sha`.
The client stores the request bytes, SHA-256, signer pin, job ID and expiry
before any dispatch. Public responses omit the raw request body.

For ordinary asynchronous jobs outside Teacher Preview, call
`qualifyIndependentTeacher({...params,phase:'dispatch'})` once.

For `candidate/teacher-preview-…`, direct dispatch and synchronous review are
refused. Stop if the staged client or the dedicated Preview schema is absent.
Follow the [private authority procedure](teacher-preview-operational-authority.md).

1. With the reviewed Preview configuration, matching repository and branch,
   and `MEL_INDEPENDENT_TEACHER_PREVIEW_STAGED_ENABLED=true`, call
   `qualifyIndependentTeacher({...params,phase:'prepare'})`. The client
   persists a new request and returns `PREPARED_AWAITING_OWNER_ADMISSION`.
   This receipt grants no permission and sends nothing to the reviewer.
2. Wait for explicit owner admission of the exact `request_id`,
   `request_sha256` and `target_sha` under the current canonical STOP
   version and revision. Admission lasts at most 15 minutes. A STOP or
   revision change invalidates it even after resume.
3. While both request and admission are valid, call
   `dispatchPreparedIndependentTeacherQualification({env,job,signal})` once.
   Only a matching `PENDING` acknowledgement permits the completion flow
   described below. Never repeat dispatch after a refusal or an ambiguous
   response. Reconcile the original job before considering a new admission.

The independent service explicitly opts in with
`MEL_COMPANION_TEACHER_ASYNC_ENABLED=true` and migrates its own isolated
database using `scripts/sql/independent-teacher-async-ledger.sql` as well as
the original ledger. It supplies `getAuthorizationEpoch({request,identity,signal})`,
an independently administered, durable non-repeating revocation generation.
The epoch must change on STOP, revoke, rearm or a trust/permission rotation,
and authorization must fail while stopped. Never use a constant epoch.
Both authorization and epoch are checked again before and after each
effect, including signature; they must never come from the request body.

- POST private `/v1/review/dispatch` with original bytes: the service checks
  Git/authority, inserts the original non-replayable claim and then a
  DISPATCHING reservation. The relay accepts exactly one dispatch
  `https://companion-teacher.internal/v1/review/dispatch` and returns HTTP
  202 with precisely schema, provider, request_id, target_sha,
  request_sha256, manifest_sha256, status=PENDING. A matching
  acknowledgement becomes PENDING, not evidence or release permission.
- The reviewer can work separately. The relay must implement durable,
  authorized dispatch and a read-only `/v1/review/complete` operation:
  HTTP 202 with the same correlation when pending, or HTTP 200 with the
  signed assertion described above once actual OAuth authorization and
  review evidence have been revalidated. No new model work may be triggered
  by completion polling. Relay responses remain independently pinned.
- The server calls `continueIndependentTeacherQualification({env,job,signal})`
  to reload the immutable original request from the client store and send
  it to private `/v1/review/complete`. On every completion, the independent
  endpoint repeats exact Git inspection and verifies the durable
  authorization epoch/trust digest/expiry (30 minutes maximum). A final
  assertion must be fresh, after the original claim, and cryptographically
  correlated. A single conditional transition PENDING -> FINALIZING precedes
  the final signer. Only durable ledger recording and reauthorization
  produce a final receipt; FINALIZED or an ambiguous FINALIZING claim
  cannot be replayed. A lost dispatch acknowledgement remains DISPATCHING
  and cannot be retried or completed automatically. Reconciliation requires
  a new independently authorized job; never delete claims to retry.

Neither pending status nor a verified receipt grants activation/development/
release. These migrations and callbacks must be provisioned independently.
The dedicated Companion relay/OAuth implementation below must still be
provisioned and connected to the actual ChatGPT reviewer. Local qualification uses real separate SQLite stores and
P-256 signatures and simulated relay/Git/OAuth identity. No physical
qualification, actual credentials, deployment or provider invocation is claimed.


## Dedicated Companion relay and isolated OAuth mode

The relay Worker composition is `src/teachers/companion-teacher-relay-worker.js`.
Its default entrypoint accepts only the dedicated protected MCP resource and
protected-resource metadata; bind its named `CompanionTeacherPrivateRelay`
entrypoint privately to the independent Teacher. No public dispatch/complete
route, no ordinary Companion capability bus. Its operational prerequisites are:

- Enable `MEL_COMPANION_TEACHER_RELAY_ENABLED` only in a dedicated isolated
  relay, with its own `MEL_COMPANION_TEACHER_RELAY_DB` migrated by
  `scripts/sql/companion-teacher-relay.sql`. Configure the relay and independent
  signer's distinct public pins, Git read-only repository/branch, OAuth issuer,
  audience ending in `/mcp/teacher`, pinned reviewer subject and exact registered
  ChatGPT OAuth client ID. Do not copy production credentials or enable Windows
  scopes. The independent endpoint and client stores remain separate.
- Privately bind `AUTH_SERVER` to an independently provisioned authorization
  Worker using `MEL_TEACHER_OAUTH_ONLY=true`, `MCP_OAUTH_ISOLATED=true`, its own
  OAuth KV namespace, issuer and GitHub OAuth callback/credentials, exact
  configured owner and reviewer client. This mode advertises only
  `mel:teacher:review` and optional `offline_access` (refresh), refuses mixed
  scopes and remembered consent, and denies production issuer/resource.
  Browser owner consent and PKCE still use the maintained OAuth Provider.
  Private token validation requires exact client, subject, resource and scope;
  grant and specific access-token revocation are checked again at completion.
  Because the maintained provider 1.2.4 exposes no token-ID lookup via public
  API, its private issuer additionally checks the version-pinned KV token record
  by SHA-256 token fingerprint (not a bearer credential). Any changed layout
  fails closed. Requalify on provider upgrades. No token is persisted in the relay.
- Bind `MEL_COMPANION_TEACHER_RELAY_AUTHORITY` privately. Its
  `authorizeTeacherPrivate({phase,identity})` and `getTeacherEpoch()` must
  verify the current authorized job and STOP state, including durable epoch
  rotation across STOP/rearm and revocation. A constant allow or static epoch
  is not acceptable. Bind `MEL_COMPANION_TEACHER_RELAY_SIGNER` privately to a
  separately controlled P-256 signer exposing only
  `signTeacherAttestation({bytes,request_id})`, not the final Teacher key.
- Connect the actual ChatGPT MCP client to the dedicated resource URL with
  explicit owner consent. Only three review tools are presented: claim,
  read pinned file and answer. Every source read is limited to the exact
  independently verified manifest and recorded. A claim belongs to one
  OAuth grant; only that grant can answer, and all manifest files must have
  been read. The answer is immutable; completing a review does not invoke
  the model again and has no activation/development/release authority.
  Missing authority, expiry, altered Git, wrong OAuth identity/scope,
  revocation and STOP fail closed.

The relay and OAuth mode are implementation code, not a deployed service.
Local tests use actual SQLite, independent Git hash verification, ephemeral
P-256 signatures and controlled OAuth/Git responses. A separate CI test
exercises the pinned real OAuth provider with isolated KV and mocked GitHub
sign-in, including browser consent, PKCE and access-token revocation. It
requires the repository dependency; neither test proves the live ChatGPT
connection. Real provisionment and physical end-to-end qualification remain
mandatory before release. No production flags or manifests are changed.
