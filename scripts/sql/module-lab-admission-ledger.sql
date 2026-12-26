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
