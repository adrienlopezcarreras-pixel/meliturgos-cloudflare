-- INTERNAL replay-protection insert. Caller MUST first authenticate native
-- device-bound HMAC and validate the shape, STOP timestamp and receipts.
-- A successful insert is NOT proof of quiescence or permission to release.
-- Bind: 1=device_id, 2=nonce, 3=lease_id, 4=stopped_at_ms,
-- 5=receipt_digest, 6=recorded_at_ms.
-- Require exactly one changed row; zero means reject, including replay.
INSERT INTO companion_native_quiescence_nonces
 (device_id,nonce,lease_id,stopped_at_ms,receipt_digest,recorded_at_ms)
SELECT ?1,?2,?3,?4,?5,?6
WHERE ?6>=?4
 AND EXISTS (
  SELECT 1 FROM companion_mission_leases
  WHERE lease_id=?3 AND device_id=?1 AND state='RELEASING'
 )
ON CONFLICT DO NOTHING;
