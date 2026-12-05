-- READ-ONLY six-mission supervision inventory for one Windows device.
-- Bind 1=device_id, 2=trusted server now_ms.
-- This is a D1 lease inventory, NOT proof of a running ChatGPT conversation.
-- No row can authorize PC control, relaunch, or lease reassignment.
WITH missions(mission_id) AS (
 VALUES ('00'),('01'),('02'),('03'),('04'),('05')
), current_slot AS (
 SELECT mission_id, lease_id, state, expires_at, heartbeat_at, issued_at
 FROM companion_mission_leases
 WHERE device_id=?1 AND state IN ('ACTIVE','RELEASING')
)
SELECT m.mission_id, s.lease_id, s.state AS lease_state,
 CASE
  WHEN s.lease_id IS NULL AND EXISTS (SELECT 1 FROM current_slot WHERE current_slot.mission_id NOT IN (SELECT missions.mission_id FROM missions)) THEN 'UNLISTED_MISSION_HOLDS_DEVICE'
  WHEN s.lease_id IS NULL AND EXISTS (SELECT 1 FROM current_slot) THEN 'OTHER_MISSION_HOLDS_DEVICE'
  WHEN s.lease_id IS NULL THEN 'NO_ACTIVE_LEASE_NOT_PROOF_OF_IDLE'
  WHEN s.state='RELEASING' THEN 'QUARANTINED'
  WHEN ?2<s.issued_at THEN 'CLOCK_BEFORE_ISSUE_BUT_STILL_LOCKED'
  WHEN s.heartbeat_at>?2 THEN 'FUTURE_HEARTBEAT_BUT_STILL_LOCKED'
  WHEN s.expires_at<=?2 THEN 'EXPIRED_BUT_STILL_LOCKED'
  WHEN s.heartbeat_at<?2-35000 THEN 'HEARTBEAT_STALE_BUT_STILL_LOCKED'
  ELSE 'OWNED'
 END AS diagnostic_status,
 (SELECT COUNT(*) FROM current_slot) AS device_locked_lease_count,
 0 AS conversation_alive_verified,
 0 AS native_control_verified,
 0 AS can_reassign
FROM missions m
LEFT JOIN current_slot s ON s.mission_id=m.mission_id
ORDER BY m.mission_id;
