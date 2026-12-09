-- INTERNAL draft: authenticated early release request, NOT terminal release.
-- Called only after trusted mission identity and capability verification.
-- No route or runtime authorization is introduced by this template.
-- Bind: 1=trusted now_ms, 2=lease_id, 3=device_id, 4=mission_id, 5=capability_hash.
-- A request may be made before OR after expiry; an expired slot remains locked.
-- No further admission/renewal in RELEASING. Native barrier and receipt
-- reconciliation are mandatory before terminal release or reassignment.
UPDATE companion_mission_leases
SET state='RELEASING', updated_at=?1
WHERE lease_id=?2 AND device_id=?3 AND mission_id=?4 AND capability_hash=?5
  AND state='ACTIVE'
  AND typeof(?1) IN ('integer','real') AND ?1=CAST(?1 AS INTEGER) AND ?1>0
  AND ?1>=issued_at AND ?1>=heartbeat_at AND ?1>=updated_at;
