-- Exclusive Windows-control lease registry for VIA missions.
-- This migration creates storage only. Acquisition remains disabled until a
-- trusted orchestrator can authenticate mission-scoped capabilities.
CREATE TABLE IF NOT EXISTS companion_mission_leases (
  lease_id TEXT PRIMARY KEY,
  device_id TEXT NOT NULL,
  mission_id TEXT NOT NULL,
  capability_hash TEXT NOT NULL CHECK (
    length(capability_hash) = 64
    AND capability_hash NOT GLOB '*[^0-9a-f]*'
  ),
  state TEXT NOT NULL CHECK (state IN ('ACTIVE', 'RELEASING', 'EXPIRED', 'REVOKED')),
  issued_at INTEGER NOT NULL,
  expires_at INTEGER NOT NULL,
  heartbeat_at INTEGER NOT NULL,
  released_at INTEGER,
  release_reason TEXT,
  created_at INTEGER NOT NULL,
  updated_at INTEGER NOT NULL,
  CHECK (length(lease_id) BETWEEN 16 AND 128),
  CHECK (length(device_id) BETWEEN 1 AND 128),
  CHECK (length(mission_id) BETWEEN 1 AND 64),
  CHECK (expires_at > issued_at),
  CHECK (heartbeat_at >= issued_at AND heartbeat_at <= expires_at),
  CHECK (released_at IS NULL OR released_at >= issued_at),
  CHECK (
    (state IN ('ACTIVE', 'RELEASING') AND released_at IS NULL AND release_reason IS NULL)
    OR
    (state IN ('EXPIRED', 'REVOKED') AND released_at IS NOT NULL
      AND release_reason IS NOT NULL
      AND length(trim(release_reason)) BETWEEN 1 AND 128)
  )
);

-- A device may have at most one lease that still owns the control slot.
-- Expired/revoked rows remain as audit history and do not block a new lease.
CREATE UNIQUE INDEX IF NOT EXISTS idx_companion_mission_leases_one_owner_per_device
  ON companion_mission_leases (device_id)
  WHERE state IN ('ACTIVE', 'RELEASING');

CREATE INDEX IF NOT EXISTS idx_companion_mission_leases_expiry
  ON companion_mission_leases (state, expires_at, heartbeat_at);

CREATE INDEX IF NOT EXISTS idx_companion_mission_leases_mission_history
  ON companion_mission_leases (mission_id, device_id, created_at);
