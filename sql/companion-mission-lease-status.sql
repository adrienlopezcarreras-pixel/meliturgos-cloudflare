-- READ-ONLY status for the six VIA missions. No control is granted by this query.
-- Bind: 1=device_id, 2=now_ms. The unique index guarantees at most
-- one ACTIVE/RELEASING owner per device, even after expiry.
-- This snapshot cannot prove native control or authorize reassignment.
SELECT
 lease_id, device_id, mission_id, state, issued_at, expires_at,
 heartbeat_at, updated_at,
 0 AS native_control_verified,
 0 AS can_reassign,
 CASE
  WHEN state='RELEASING' THEN 'QUARANTINED'
  WHEN ?2<issued_at THEN 'CLOCK_BEFORE_ISSUE_BUT_STILL_LOCKED'
  WHEN heartbeat_at>?2 THEN 'FUTURE_HEARTBEAT_BUT_STILL_LOCKED'
  WHEN expires_at<=?2 THEN 'EXPIRED_BUT_STILL_LOCKED'
  WHEN heartbeat_at<?2-35000 THEN 'HEARTBEAT_STALE_BUT_STILL_LOCKED'
  ELSE 'OWNED'
 END AS control_status
FROM companion_mission_leases
WHERE device_id=?1 AND state IN ('ACTIVE','RELEASING')
ORDER BY issued_at DESC LIMIT 1;
