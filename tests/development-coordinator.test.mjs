import assert from 'node:assert/strict';
import { test } from 'node:test';
import { createTeacherReviewRequest, applyTeacherReview } from '../src/teachers/teacher-request.js';
import { completeTeacherCouncil, TEST_CANDIDATE_SHA } from './helpers/teacher-review-fixtures.mjs';

test('teacher review request requires complete inspection and an exact candidate SHA', () => {
  assert.throws(() => createTeacherReviewRequest({ goal: 'x' }), /TEACHER_INSPECTION_REQUIRED/);
  assert.throws(() => createTeacherReviewRequest({ goal: 'x', inspection: { status: 'PARTIAL', evidence: [] } }), /TEACHER_INSPECTION_INCOMPLETE/);
  assert.throws(() => createTeacherReviewRequest({ goal: 'x', inspection: { status: 'COMPLETE', evidence: [{}] } }), /TEACHER_TARGET_SHA_REQUIRED/);
  assert.throws(() => createTeacherReviewRequest({ goal: 'x', inspection: { status: 'COMPLETE', evidence: [{}] }, candidate: { sha: 'abc' } }), /TEACHER_TARGET_SHA_REQUIRED/);
});

test('teacher review contract redacts secret-like keys and requires matching request id and exact SHA', () => {
  const request = createTeacherReviewRequest({
    goal: 'Ajouter une compétence de test',
    council: completeTeacherCouncil(),
    inspection: { status: 'COMPLETE', evidence: [{ path: 'src/router.js' }] },
    candidate: { sha: TEST_CANDIDATE_SHA },
    spec: { purpose: 'test' },
    security: { token: 'should-not-leak', note: 'safe' },
  });
  assert.equal(request.type, 'MEL_TEACHER_REVIEW_REQUEST');
  assert.equal(request.target_sha, TEST_CANDIDATE_SHA);
  assert.equal(request.security.token, '[REDACTED]');
  assert.throws(() => applyTeacherReview(request, { request_id: 'wrong', target_sha: TEST_CANDIDATE_SHA, verdict: 'APPROVE_PLAN' }), /MISMATCH/);
  const review = applyTeacherReview(request, { request_id: request.request_id, target_sha: TEST_CANDIDATE_SHA, verdict: 'APPROVE_PLAN', feedback: 'ok' });
  assert.equal(review.development_allowed, true);
});
