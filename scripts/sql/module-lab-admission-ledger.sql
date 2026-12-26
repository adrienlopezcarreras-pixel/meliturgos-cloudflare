-- Apply only to the independently provisioned MODULE_LAB_ADMISSION_DB.
-- Never apply to production D1. No control row is inserted here.
CREATE TABLE IF NOT EXISTS module_lab_admission_control (
  id INTEGER PRIMARY KEY CHECK(id=1),
  owner TEXT NOT NULL,
  source_sha TEXT NOT NULL CHECK(length(source_sha)=40),
  owner_control_version INTEGER NOT NULL CHECK(owner_control_version>0),
  owner_control_sha256 TEXT NOT NULL CHECK(length(owner_control_sha256)=64),
  enabled INTEGER NOT NULL DEFAULT 0 CHECK(enabled IN (0,1)),
  paused INTEGER NOT NULL DEFAULT 1 CHECK(paused IN (0,1)),
  owner_stopped INTEGER NOT NULL DEFAULT 1 CHECK(owner_stopped IN (0,1))
);
CREATE TABLE IF NOT EXISTS module_lab_admission_reservations (
  grant_id TEXT PRIMARY KEY NOT NULL,
  proof_sha256 TEXT UNIQUE NOT NULL CHECK(length(proof_sha256)=64),
  key_sha256 TEXT NOT NULL CHECK(length(key_sha256)=64),
  owner TEXT NOT NULL,
  source_sha TEXT NOT NULL CHECK(length(source_sha)=40),
  module_id TEXT NOT NULL,
  plan_sha256 TEXT NOT NULL CHECK(length(plan_sha256)=64),
  owner_control_version INTEGER NOT NULL CHECK(owner_control_version>0),
  owner_control_sha256 TEXT NOT NULL CHECK(length(owner_control_sha256)=64),
  reserved_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL CHECK(expires_at>reserved_at),
  status TEXT NOT NULL CHECK(status='RESERVED_PENDING_EXECUTION_GATE')
);

-- Separate one-shot execution claim. A crash or uncertain reply never releases
-- a claim. There is deliberately no auto-retry or lease expiration.
CREATE TABLE IF NOT EXISTS module_lab_generation_claims (
  grant_id TEXT PRIMARY KEY NOT NULL,
  proof_sha256 TEXT UNIQUE NOT NULL CHECK(length(proof_sha256)=64),
  plan_sha256 TEXT NOT NULL CHECK(length(plan_sha256)=64),
  owner_control_sha256 TEXT NOT NULL CHECK(length(owner_control_sha256)=64),
  claimed_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('CLAIMED_NON_REPLAYABLE','DISPATCHED_NON_REPLAYABLE','GENERATED_UNVERIFIED')),
  candidate_digest TEXT CHECK(candidate_digest IS NULL OR length(candidate_digest)=64),
  CHECK((state IN ('CLAIMED_NON_REPLAYABLE','DISPATCHED_NON_REPLAYABLE') AND candidate_digest IS NULL) OR
        (state='GENERATED_UNVERIFIED' AND candidate_digest IS NOT NULL)),
  FOREIGN KEY(grant_id) REFERENCES module_lab_admission_reservations(grant_id)
);
