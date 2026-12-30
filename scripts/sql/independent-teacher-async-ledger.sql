-- Private independent Teacher store only. Existing review ledger remains
-- the single durable non-replayable admission/receipt record.
CREATE TABLE IF NOT EXISTS independent_teacher_async_ledger (
  request_id TEXT PRIMARY KEY NOT NULL,
  request_sha256 TEXT NOT NULL,
  target_sha TEXT NOT NULL,
  trust_sha256 TEXT NOT NULL,
  epoch TEXT NOT NULL,
  claimed_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('DISPATCHING','PENDING','FINALIZING','FINALIZED')),
  CHECK(expires_at > claimed_at)
);
