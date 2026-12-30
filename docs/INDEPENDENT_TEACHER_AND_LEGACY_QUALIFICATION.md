# Independent Teacher and LEGACY qualification (not release authorization)

The two private qualification adapters are fail-closed. No Cloudflare binding,
production flag, key, promotion route or workflow authorization is added.

## Teacher
Private authenticated server code may call `qualifyIndependentTeacher` after
authenticating the owning job and confirming the current owner control. It
reconstructs the candidate inspection using remote pinned Git blobs; the
low-level exchange adapter must not be exposed as an HTTP or caller-proof API.
Configure a private service binding MEL_INDEPENDENT_TEACHER_SERVICE, an
independently obtained public P-256 JWK (MEL_INDEPENDENT_TEACHER_PUBLIC_JWK),
its pinned key identity (MEL_INDEPENDENT_TEACHER_KEY_SHA256), and explicit
MEL_INDEPENDENT_TEACHER_EXCHANGE_ENABLED=true only in a qualification environment.
No fallback provider, arbitrary URL or public route is permitted.
The service receives the exact serialized request and x-mel-request-sha256.
Its response must match that digest, request ID and target SHA and contain a
fresh detached P-256 SHA-256 signature. Signature encoding is standard padded
base64 over 64-byte IEEE P1363 r||s; signing input is UTF-8 JSON.stringify of the
fixed array returned by independentTeacherSigningTuple. Key identity is SHA-256
of UTF-8 JSON.stringify(["EC","P-256",x,y]). Private keys are never sent.
The verdict is diagnostic; development, activation and release remain false.
The real private service, its authentication, key custody/revocation, privacy,
STOP behavior, timeout cooperation, and real round trip remain to be qualified.
The receipt hashes the review, not its evidence contents: independently inspect
the artifact before relying on its contents.

## LEGACY
Run offline only:
`node scripts/verify-legacy-promotion-qualification.mjs evidence.json trust-anchor.json`.
Evidence file has proof, context, ci and control; separate trust anchor has
jwk and keySha256. Acquire context, the latest exact candidate CI run and
attempt, current owner-control state and evidence independently from trusted
sources, not from the candidate or its signatory. Sign only the fixed array
returned by legacyPromotionSigningTuple; use the same signature encoding and
key-identity scheme as Teacher, with the distinct LEGACY domain.
The receipt binds repository, candidate branch/head/base, successful full
candidate CI run and attempt, explicit non-STOP owner control revision, review,
security, provenance and rollback digests, and short expiry. The offline tool
does not fetch or establish the freshness of the external sources or check
artifact contents; a synthetic input is not a qualification of production.
Promotion and release remain false even on verification success. Existing
LEGACY workflow blocking remains unchanged until actual independent evidence,
owner grant consumption, anti-replay, atomic promotion and qualification.
