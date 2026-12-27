-- Separate, private Companion Teacher relay store. No access tokens or signing keys.
CREATE TABLE IF NOT EXISTS companion_teacher_relay (
  request_id TEXT PRIMARY KEY NOT NULL,
  request_sha256 TEXT NOT NULL,
  target_sha TEXT NOT NULL,
  manifest_sha256 TEXT NOT NULL,
  manifest TEXT NOT NULL,
  trust_sha256 TEXT NOT NULL,
  epoch TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  state TEXT NOT NULL CHECK(state IN ('PENDING','CLAIMED','ANSWERED')),
  subject TEXT,
  grant_id TEXT,
  token_expires_at INTEGER,
  token_id TEXT,
  verdict TEXT,
  feedback TEXT,
  evidence TEXT,
  CHECK(expires_at > created_at)
);
CREATE TABLE IF NOT EXISTS companion_teacher_relay_read (
  request_id TEXT NOT NULL,
  path TEXT NOT NULL,
  blob_sha TEXT NOT NULL,
  PRIMARY KEY(request_id,path)
);

-- Additive migration: the reservation is permanent even when signing, STOP,
-- revocation, or transport failure prevents the receipt from being delivered.
-- Do not remove reservations or use a legacy relay schema for live reviews.
CREATE TABLE IF NOT EXISTS companion_teacher_relay_finalization (
  request_id TEXT PRIMARY KEY NOT NULL,
  request_sha256 TEXT NOT NULL,
  epoch TEXT NOT NULL,
  trust_sha256 TEXT NOT NULL,
  reserved_at INTEGER NOT NULL
);
