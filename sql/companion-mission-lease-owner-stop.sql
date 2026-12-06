-- INTERNAL owner STOP quarantine. This does not free the Windows slot.
-- Invoke only after verifying persisted owner STOP state. Existing proposals
-- must be revoked and native execution receipts reconciled before finalization.
-- Bind: 1=now_ms, 2=device_id.
UPDATE companion_mission_leases
SET state='RELEASING', updated_at=?1
WHERE device_id=?2 AND state='ACTIVE' AND ?1>=updated_at;
