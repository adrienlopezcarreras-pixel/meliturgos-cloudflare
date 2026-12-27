# Independent Module Lab candidate provenance producer

Run only in the independently administered qualification environment, on an
operator-selected, independently obtained local Git object database and through
read-only admission ledger/plan bindings. The operator must independently
authenticate the repository and candidate identity and provide the exact
candidate SHA. This producer does not fetch, create, checkout, commit, modify,
sign or deploy any candidate, nor run candidate code.

The qualified collector is
`collectModuleLabCandidateProvenance({env,actor,grantId,candidateSha,repositoryDir,runId,signal})`
from `scripts/module-lab-candidate-provenance.mjs`. Its trusted composition
supplies an absolute path to the Git clone, the real ledger and authorization
store bindings, and the authenticated owner. No caller-supplied receipt,
plan, diff, result or arbitrary Git command is accepted. Do not mount it as a
public capability or use it to create authority.

The collector:

1. Reads the durable GENERATED_UNVERIFIED claim joined to its exact
   reservation, rejects revoked/ambiguous claims, and loads the canonical
   reviewed plan by its SHA-256 in the independent admission store.
2. Uses only read-only Git commands with pinned 40-hex SHA, no replace
   objects, no lazy fetch, no remote protocol, no interactive credential
   prompt and bounded buffers/time. Recomputes both commit object hashes;
   the candidate must have exactly the admitted source as its sole parent.
3. Reads both full recursive trees in binary-safe NUL-delimited form and
   reconstructs every raw tree object including the root to verify SHA-1.
   Verifies complete path/type/mode set equality; only the approved existing
   regular module files may change. Test files, unreviewed content, additions,
   deletions, renames, mode changes, symlinks and submodule changes are refused.
4. Reads actual approved source/candidate/test Git blob bytes, rehashes them,
   checks the tests remain identical, and independently recomputes the
   generated candidate digest in reviewed path order.
5. Re-reads the exact plan and ledger and checks trust/abort before producing
   the **single** canonical provenance report bytes and SHA-256.

Store the exact returned bytes as
`module-lab/qualification-report/v1/<sha256>.json` using the independent
qualification custodian. Only after separately observing actual validation,
tests, sandbox and security outcomes may that custodian aggregate and
independently sign the five reports using the existing qualification
protocol. This collector does not sign, write the report, authorize activation
or produce a release grant. The existing verifier additionally authenticates
the admission envelope, repository identity and candidate remote pin.

Tests use actual local Git commits/trees/blobs, SQLite ledger SQL and the
existing candidate verifier with an independently generated P-256 fixture
signature. In the aggregate verifier test, only the provenance report is
produced from actual Git inspection; validation/tests/sandbox/security are
explicit fixtures. No actual generated MiMo candidate, deployed release,
external Git identity, physical sandbox or owner signing service is claimed.
A missing or revoked physical candidate must stay unqualified.
