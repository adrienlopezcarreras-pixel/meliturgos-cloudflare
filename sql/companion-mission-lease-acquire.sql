-- Internal-only atomic lease acquisition. Never expose this SQL to
-- untrusted MCP callers; authenticate mission identity in the orchestrator.
-- Bind: 1=lease_id, 2=device_id, 3=mission_id, 4=capability_hash,
-- 5=now_ms, 6=expiry_ms, 7=max_lease_lifetime_ms.
-- Mission IDs outside the six canonical slots are rejected in SQL too.
-- This is defense-in-depth, NOT mission authentication.
-- Precondition: expiry_ms is bounded by the orchestrator policy.
-- An ACTIVE or RELEASING lease blocks the insert, even if stale: recovery
-- must explicitly reconcile/revoke it before granting a new owner.
INSERT INTO companion_mission_leases
 (lease_id,device_id,mission_id,capability_hash,state,issued_at,expires_at,
  heartbeat_at,created_at,updated_at)
SELECT ?1,?2,?3,?4,'ACTIVE',?5,?6,?5,?5,?5
WHERE ?3 IN ('00','01','02','03','04','05')
  AND typeof(?5) IN ('integer','real') AND ?5=CAST(?5 AS INTEGER) AND ?5>0
  AND typeof(?6) IN ('integer','real') AND ?6=CAST(?6 AS INTEGER)
  AND typeof(?7) IN ('integer','real') AND ?7=CAST(?7 AS INTEGER)
  AND ?6 > ?5 AND ?6 <= (?5 + ?7)
  AND ?7 BETWEEN 1000 AND 3600000
  AND NOT EXISTS (
    SELECT 1 FROM companion_mission_leases
    WHERE device_id=?2 AND state IN ('ACTIVE','RELEASING')
  )
ON CONFLICT DO NOTHING;
