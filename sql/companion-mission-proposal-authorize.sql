-- INTERNAL draft one-use authorization. Not wired to the Worker/native runtime.
-- Must run after trusted mission authentication and owner consent checks.
-- Bind: 1=proposal_nonce, 2=lease_id, 3=device_id, 4=mission_id,
-- 5=capability_hash, 6=trusted server now_ms.
-- The binding alone is insufficient: recheck the ACTIVE lease at authorization.
UPDATE computer_signed_proposals
SET status='AUTHORIZED_ONCE'
WHERE nonce=?1 AND device_id=?3 AND status='PENDING'
 AND issued_at<=?6 AND expires_at>?6
 AND typeof(?6) IN ('integer','real')
 AND ?6=CAST(?6 AS INTEGER) AND ?6>0
 AND EXISTS (
  SELECT 1 FROM companion_mission_proposal_bindings b
  JOIN companion_mission_leases l ON l.lease_id=b.lease_id
  WHERE b.proposal_nonce=?1 AND b.lease_id=?2
   AND b.device_id=?3 AND b.mission_id=?4
   AND l.device_id=?3 AND l.mission_id=?4
   AND l.capability_hash=?5 AND l.state='ACTIVE'
   AND l.issued_at<=?6 AND l.heartbeat_at<=?6
   AND l.expires_at>?6 AND b.bound_at<=?6
 );
