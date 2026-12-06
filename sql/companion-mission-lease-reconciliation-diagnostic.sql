-- READ-ONLY diagnostics based on actual Companion proposal statuses.
-- REPORTED_* is a signed device CLAIM, not independent proof of quiescence.
-- REVOKED_AFTER_AUTHORIZATION is hazardous: the action may already have run.
-- No result of this query authorizes lease release.
-- Bind: 1=device_id.
SELECT
 COUNT(*) AS total_proposals,
 COALESCE(SUM(CASE WHEN status IN ('PENDING','CLAIMED','AUTHORIZED_ONCE')
   THEN 1 ELSE 0 END),0) AS open_proposals,
 COALESCE(SUM(CASE WHEN status IN ('CLAIMED','AUTHORIZED_ONCE','REVOKED_AFTER_AUTHORIZATION')
   THEN 1 ELSE 0 END),0) AS possibly_executing,
 COALESCE(SUM(CASE WHEN substr(status, 1, 9) = 'REPORTED_'
   THEN 1 ELSE 0 END),0) AS device_reported,
 COALESCE(SUM(CASE WHEN status='REVOKED_AFTER_AUTHORIZATION'
   THEN 1 ELSE 0 END),0) AS revoked_after_authorization,
 COALESCE(SUM(CASE WHEN status NOT IN
   ('PENDING','CLAIMED','AUTHORIZED_ONCE','REVOKED','REVOKED_AFTER_AUTHORIZATION')
   AND substr(status, 1, 9) <> 'REPORTED_'
   THEN 1 ELSE 0 END),0) AS unrecognized_statuses
FROM computer_signed_proposals WHERE device_id=?1;
