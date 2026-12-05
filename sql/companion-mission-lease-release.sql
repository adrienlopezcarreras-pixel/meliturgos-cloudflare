-- INTERNAL lease-owner terminal release: FAIL CLOSED.
-- A valid capability does not prove that native Windows commands have stopped.
-- Until native quiescence and receipt reconciliation are attested, no lease
-- owner may transition ACTIVE/RELEASING into a terminal state. An expired
-- heartbeat is likewise insufficient evidence.
-- Bind: 1=terminal_state, 2=release_reason, 3=now_ms,
-- 4=lease_id, 5=device_id, 6=mission_id, 7=capability_hash.
UPDATE companion_mission_leases
SET state=?1,release_reason=?2,released_at=?3,updated_at=?3
WHERE lease_id=?4 AND device_id=?5 AND mission_id=?6
  AND capability_hash=?7 AND state IN ('ACTIVE','RELEASING')
  AND ?1 IN ('EXPIRED','REVOKED')
  AND ?2 IS NOT NULL AND length(trim(?2)) BETWEEN 1 AND 128
  AND ?3>=issued_at AND ?3>=updated_at
  AND 0=1; -- Safety gate: native proof not implemented.
