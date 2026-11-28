import test from "node:test";
import assert from "node:assert/strict";
import { reviewReleaseRefs, RELEASE_BRANCH, REPOSITORY } from "../scripts/review-owner-release.mjs";

const A = "a".repeat(40);
const B = "b".repeat(40);
const time = "2026-11-28T08:00:00.000Z";
const refs = (main, release) => main + "\trefs/heads/main\n" +
  release + "\trefs/heads/" + RELEASE_BRANCH + "\n";

test("matching refs report observation, never approval", () => {
  const r = reviewReleaseRefs(refs(A, A), time);
  assert.equal(r.status, "MATCHED_AT_OBSERVATION");
  assert.equal(r.main_sha, A);
  assert.equal(r.release_sha, A);
  assert.equal(r.observed_at, time);
  assert.equal(r.approval, "NOT_REQUESTED");
  assert.equal(r.execution, "NOT_PERFORMED");
  assert.equal(r.owner_review_url, REPOSITORY + "/actions/workflows/deploy-cloudflare-release.yml");
  assert.ok(Object.isFrozen(r));
});

test("different pointers remain a mismatch", () => {
  const r = reviewReleaseRefs(refs(A, B), time);
  assert.equal(r.status, "MISMATCH");
  assert.equal(r.approval, "NOT_REQUESTED");
  assert.equal(r.execution, "NOT_PERFORMED");
});

test("missing, malformed, duplicate, unknown and zero refs fail closed", () => {
  for (const s of ["", A + "\trefs/heads/main\n", refs("bad", A),
    refs(A, A) + A + "\trefs/heads/main\n",
    refs(A, A) + B + "\trefs/heads/other\n",
    refs("0".repeat(40), A)]) {
    assert.throws(() => reviewReleaseRefs(s, time), /RELEASE_REFS_(INVALID|MISSING)/);
  }
});

test("ref order does not alter result", () => {
  assert.deepEqual(reviewReleaseRefs(refs(A, A), time),
    reviewReleaseRefs(refs(A, A).trim().split("\n").reverse().join("\n"), time));
});
