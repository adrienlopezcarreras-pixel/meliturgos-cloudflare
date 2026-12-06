-- INTERNAL lease SQL templates. Do not expose as HTTP/MCP actions.
-- Bindings are supplied only after the trusted orchestrator authenticates the
-- mission-scoped capability. D1 execution should inspect changes and use
-- conditional writes; never SELECT-then-UPDATE without a condition.
--
-- acquire: INSERT INTO companion_mission_leases (...) VALUES (...);
-- The unique partial index enforces one ACTIVE/RELEASING lease per device.
-- On SQLITE_CONSTRAINT, return BUSY, not a second reservation.
--
-- renew: only the current, fresh owner can extend within the original lifetime.
-- Bind: 1=heartbeat_at, 2=expires_at, 3=updated_at, 4=lease_id,
-- 5=device_id, 6=mission_id, 7=capability_hash, 8=now,
-- 9=max_heartbeat_age_ms, 10=max_lease_lifetime_ms.
UPDATE companion_mission_leases
SET heartbeat_at = ?1, expires_at = ?2, updated_at = ?3
WHERE lease_id = ?4 AND device_id = ?5 AND mission_id = ?6
  AND capability_hash = ?7 AND state = 'ACTIVE'
  AND ?9 BETWEEN 1000 AND 35000
  AND ?10 BETWEEN 1000 AND 3600000
  AND ?8 >= issued_at AND ?8 >= heartbeat_at
  AND expires_at > ?8 AND heartbeat_at >= (?8 - ?9)
  AND ?1 >= heartbeat_at AND ?1 <= ?8
  AND ?2 > ?8 AND ?2 <= (issued_at + ?10)
  AND ?3 >= updated_at;
