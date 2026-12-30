-- Additive, dedicated ledger. Missing storage disables the GPU path only.
CREATE TABLE IF NOT EXISTS mimo_kaggle_cycles (
  draft_id TEXT PRIMARY KEY NOT NULL,
  manifest_sha256 TEXT UNIQUE NOT NULL,
  approval_sha256 TEXT UNIQUE NOT NULL,
  dataset_sha256 TEXT UNIQUE NOT NULL,
  run_id INTEGER UNIQUE NOT NULL CHECK(run_id>0),
  control_sha256 TEXT NOT NULL,
  source_sha TEXT NOT NULL,
  kernel_id TEXT UNIQUE NOT NULL,
  started_at INTEGER NOT NULL CHECK(started_at>0),
  status TEXT NOT NULL CHECK(status IN ('RESERVED','CLAIMED','SUBMITTED','COMPLETE','ERROR','CANCELLED')),
  observed_at INTEGER NOT NULL CHECK(observed_at>=started_at)
);
CREATE UNIQUE INDEX IF NOT EXISTS mimo_kaggle_active ON mimo_kaggle_cycles((1))
  WHERE status IN ('RESERVED','CLAIMED','SUBMITTED');
