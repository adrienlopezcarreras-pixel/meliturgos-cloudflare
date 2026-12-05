-- DRAFT ONLY: mission-bound atomic PENDING -> CLAIMED transition.
-- NOT connected to the production Worker. Existing claim arbitration and
-- signed-proposal delivery MUST be preserved when integrating this statement.
-- Bind: 1=proposal_nonce, 2=lease_id, 3=device_id, 4=mission_id,
-- 5=capability_hash, 6=trusted server now_ms.
-- Proposal times are Unix seconds; device/lease times are milliseconds.
UPDATE computer_signed_proposals
SET status='CLAIMED'
WHERE nonce=?1 AND device_id=?3 AND status='PENDING'
 AND issued_at<=CAST(?6/1000 AS INTEGER)
 AND expires_at>CAST(?6/1000 AS INTEGER)
 AND typeof(?6) IN ('integer','real')
 AND ?6=CAST(?6 AS INTEGER) AND ?6>0
 AND EXISTS (
  SELECT 1 FROM computer_devices d WHERE d.id=?3
   AND d.halted=0
   AND json_extract(d.metadata,'$.remote_access_enabled')=1
   AND json_extract(d.metadata,'$.windows_session_id')>0
   AND json_extract(d.metadata,'$.windows_interactive')=1
   AND d.last_seen_at<=?6 AND d.last_seen_at>=?6-35000
 )
 AND EXISTS (
  SELECT 1 FROM companion_mission_proposal_bindings b
  JOIN companion_mission_leases l ON l.lease_id=b.lease_id
  WHERE b.proposal_nonce=?1 AND b.lease_id=?2
   AND b.device_id=?3 AND b.mission_id=?4
   AND l.device_id=?3 AND l.mission_id=?4
   AND l.capability_hash=?5 AND l.state='ACTIVE'
   AND l.issued_at<=?6 AND l.heartbeat_at>=l.issued_at AND l.heartbeat_at<=?6
   AND (?6-l.heartbeat_at)<=35000
   AND l.expires_at>?6 AND l.expires_at>l.issued_at
   AND l.expires_at-l.issued_at<=3600000
   AND b.bound_at>=l.issued_at AND b.bound_at<=?6
 )
 AND NOT EXISTS (
  SELECT 1 FROM computer_signed_proposals active
  WHERE active.device_id=?3 AND active.nonce<>?1
   AND active.status IN ('CLAIMED','AUTHORIZED_ONCE')
   AND active.expires_at>CAST(?6/1000 AS INTEGER)
 );
