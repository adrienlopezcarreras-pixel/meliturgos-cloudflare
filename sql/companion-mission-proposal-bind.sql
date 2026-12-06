-- INTERNAL provenance recording only; does not authorize or execute Windows input.
-- Caller must independently authenticate mission capability and owner consent.
-- Bind: 1=proposal_nonce, 2=lease_id, 3=device_id, 4=mission_id,
-- 5=capability_hash, 6=trusted server now_ms.
-- Proposal timestamps are Unix seconds; lease timestamps are milliseconds.
-- A pending proposal is eligible for a binding only while the matching
-- exclusive lease is ACTIVE and both proposal and lease are unexpired.
INSERT INTO companion_mission_proposal_bindings
 (proposal_nonce,lease_id,device_id,mission_id,bound_at)
SELECT p.nonce,l.lease_id,l.device_id,l.mission_id,?6
FROM computer_signed_proposals AS p
JOIN companion_mission_leases AS l
 ON l.device_id=p.device_id
WHERE p.nonce=?1 AND l.lease_id=?2 AND l.device_id=?3
 AND l.mission_id=?4 AND l.capability_hash=?5
 AND l.state='ACTIVE' AND p.status='PENDING'
 AND typeof(?6) IN ('integer','real')
 AND ?6=CAST(?6 AS INTEGER) AND ?6>0
 AND ?6>=l.issued_at AND l.heartbeat_at>=l.issued_at AND ?6>=l.heartbeat_at
 AND (?6-l.heartbeat_at)<=35000
 AND l.expires_at>l.issued_at AND l.expires_at-l.issued_at<=3600000
 AND ?6<l.expires_at AND CAST(?6/1000 AS INTEGER)<p.expires_at
 AND p.issued_at<=CAST(?6/1000 AS INTEGER)
 AND NOT EXISTS (SELECT 1 FROM companion_mission_proposal_bindings AS b
                 WHERE b.proposal_nonce=p.nonce)
ON CONFLICT DO NOTHING;
