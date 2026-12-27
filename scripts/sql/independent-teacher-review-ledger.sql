-- Apply only to the independently administered Teacher service's own store.
CREATE TABLE IF NOT EXISTS independent_teacher_review_ledger (
  request_id TEXT PRIMARY KEY NOT NULL,
  target_sha TEXT NOT NULL,
  request_sha256 TEXT NOT NULL,
  key_sha256 TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('CLAIMED_NON_REPLAYABLE','REVIEWED_DIAGNOSTIC')),
  evidence_sha256 TEXT,
  evidence TEXT,
  receipt_sha256 TEXT,
  CHECK ((state = 'CLAIMED_NON_REPLAYABLE' AND evidence_sha256 IS NULL AND evidence IS NULL AND receipt_sha256 IS NULL)
    OR (state = 'REVIEWED_DIAGNOSTIC' AND evidence_sha256 IS NOT NULL AND evidence IS NOT NULL AND receipt_sha256 IS NOT NULL))
);
