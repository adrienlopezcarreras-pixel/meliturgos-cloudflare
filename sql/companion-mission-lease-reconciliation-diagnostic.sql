-- READ-ONLY diagnostic of outstanding Companion proposals for a device.
-- This is NOT a native-quiescence attestation. Zero open proposals does not
-- prove that a command has stopped or that every receipt was reconciled.
-- Bind: 1=device_id.
SELECT
  COUNT(*) AS total_proposals,
  COALESCE(SUM(CASE WHEN status IN ('PENDING','CLAIMED','AUTHORIZED_ONCE')
    THEN 1 ELSE 0 END),0) AS open_proposals,
  COALESCE(SUM(CASE WHEN status IN ('CLAIMED','AUTHORIZED_ONCE')
    THEN 1 ELSE 0 END),0) AS possibly_executing,
  COALESCE(SUM(CASE WHEN status NOT IN
    ('PENDING','CLAIMED','AUTHORIZED_ONCE','COMPLETED','FAILED','REVOKED','EXPIRED')
    THEN 1 ELSE 0 END),0) AS unrecognized_statuses
FROM computer_signed_proposals WHERE device_id=?1;
