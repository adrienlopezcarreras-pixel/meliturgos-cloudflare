-- Replay ledger for future authenticated native quiescence attestations.
-- Storage only: this migration does not enable STOP finalization.
CREATE TABLE IF NOT EXISTS companion_native_quiescence_nonces (
  device_id TEXT NOT NULL,
  nonce TEXT NOT NULL CHECK(length(nonce)=32 AND nonce NOT GLOB '*[^0-9a-f]*'),
  lease_id TEXT NOT NULL,
  stopped_at_ms INTEGER NOT NULL,
  receipt_digest TEXT NOT NULL CHECK(length(receipt_digest)=64 AND receipt_digest NOT GLOB '*[^0-9a-f]*'),
  recorded_at_ms INTEGER NOT NULL,
  PRIMARY KEY(device_id,nonce),
  FOREIGN KEY(lease_id) REFERENCES companion_mission_leases(lease_id),
  CHECK(recorded_at_ms>=stopped_at_ms),
  CHECK(length(device_id) BETWEEN 1 AND 128),
  CHECK(length(lease_id) BETWEEN 16 AND 128)
);
CREATE INDEX IF NOT EXISTS idx_companion_native_quiescence_nonces_lease
 ON companion_native_quiescence_nonces(lease_id,recorded_at_ms);
