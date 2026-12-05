-- INTERNAL owner STOP finalization: deliberately FAIL CLOSED.
-- No native Windows quiescence attestation or receipt reconciliation proof
-- exists yet. The earlier placeholder could free a slot based solely on a
-- RELEASING state, which is not evidence that Windows stopped executing.
--
-- This statement must remain a no-op until a separate reviewed implementation
-- verifies persisted owner STOP, signed native quiescence, and reconciled
-- receipts in the same authorization boundary. Do not remove the guard just
-- because the queue appears empty or the lease expires.
-- Bind: 1=now_ms, 2=device_id, 3=lease_id.
UPDATE companion_mission_leases
SET state='REVOKED', release_reason='OWNER_STOP',
    released_at=?1, updated_at=?1
WHERE device_id=?2 AND lease_id=?3 AND state='RELEASING'
  AND ?1>=issued_at AND ?1>=updated_at
  AND 0 = 1; -- Safety gate: native proof not implemented.
