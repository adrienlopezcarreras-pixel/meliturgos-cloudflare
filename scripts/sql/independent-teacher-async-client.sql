-- Apply only to the client/MEL authenticated server job store, never public.
CREATE TABLE IF NOT EXISTS independent_teacher_async_request (
  job_id TEXT PRIMARY KEY NOT NULL,
  request_id TEXT UNIQUE NOT NULL,
  target_sha TEXT NOT NULL,
  request_sha256 TEXT NOT NULL,
  request_body TEXT NOT NULL,
  signer_key_sha256 TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  CHECK(expires_at > created_at)
);

-- Dedicated staged Preview marker. Do not backfill legacy requests.
CREATE TABLE IF NOT EXISTS independent_teacher_preview_dispatch (
  job_id TEXT PRIMARY KEY NOT NULL,
  request_id TEXT UNIQUE NOT NULL,
  request_sha256 TEXT NOT NULL,
  claimed_at INTEGER CHECK(claimed_at IS NULL OR claimed_at > 0),
  FOREIGN KEY(job_id) REFERENCES independent_teacher_async_request(job_id)
);
