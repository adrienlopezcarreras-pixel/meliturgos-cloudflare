-- INTERNAL draft one-use authorization. Not wired to the Worker/native runtime.
-- Must run after trusted mission authentication and owner consent checks.
-- Bind: 1=proposal_nonce, 2=lease_id, 3=device_id, 4=mission_id,
-- 5=capability_hash, 6=trusted server now_ms.
-- Proposal timestamps are Unix seconds; lease timestamps are milliseconds.
-- Existing Worker authorizes from CLAIMED, not PENDING. Recheck ACTIVE lease.
UPDATE computer_signed_proposals
SET status='AUTHORIZED_ONCE'
WHERE nonce=?1 AND device_id=?3 AND status='CLAIMED'
 AND issued_at<=CAST(?6/1000 AS INTEGER) AND expires_at>CAST(?6/1000 AS INTEGER)
 AND typeof(?6) IN ('integer','real')
 AND ?6=CAST(?6 AS INTEGER) AND ?6>0
 -- Recheck the same owner STOP / Windows readiness gates as the live Worker.
 AND EXISTS (
  SELECT 1 FROM computer_devices d WHERE d.id=?3
   AND d.halted=0
   AND json_extract(d.metadata,'$.remote_access_enabled')=1
   AND json_extract(d.metadata,'$.windows_session_id')>0
   AND json_extract(d.metadata,'$.windows_interactive')=1
   AND d.last_seen_at<=?6
   AND d.last_seen_at>=?6-35000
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
 -- Defensive exclusivity: a second in-flight proposal must never authorize
 -- even if it appeared after this proposal was claimed.
 AND NOT EXISTS (
  SELECT 1 FROM computer_signed_proposals competing
  WHERE competing.device_id=?3 AND competing.nonce<>?1
   AND competing.status IN ('CLAIMED','AUTHORIZED_ONCE')
   AND competing.expires_at>CAST(?6/1000 AS INTEGER)
 );
