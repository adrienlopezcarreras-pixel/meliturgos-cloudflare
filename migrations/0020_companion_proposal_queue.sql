CREATE TABLE IF NOT EXISTS computer_signed_proposals (
  nonce TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  action TEXT NOT NULL,
  payload_json TEXT NOT NULL,
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  status TEXT NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_computer_signed_proposals_device_status_expiry
  ON computer_signed_proposals (device_id, status, expires_at, nonce);
