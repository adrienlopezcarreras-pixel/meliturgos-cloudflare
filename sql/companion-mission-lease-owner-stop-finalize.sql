-- INTERNAL owner STOP finalization. This frees the Windows slot ONLY
-- after native Companion confirms no in-flight command and all receipts have
-- been reconciled. The SQL does not independently prove native quiescence:
-- callers must be trusted, and the finalization endpoint must remain disabled
-- until the Windows/native proof is implemented.
-- Bind: 1=now_ms, 2=device_id, 3=lease_id.
UPDATE companion_mission_leases
SET state='REVOKED', release_reason='OWNER_STOP',
    released_at=?1, updated_at=?1
WHERE device_id=?2 AND lease_id=?3 AND state='RELEASING'
  AND ?1>=issued_at AND ?1>=updated_at;
