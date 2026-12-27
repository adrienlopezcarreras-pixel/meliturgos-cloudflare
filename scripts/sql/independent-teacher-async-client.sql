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
