-- Draft provenance registry only. Not connected to proposal authorization.
-- Never treat a binding row as proof of native execution or permission to act.
-- A trusted Worker must atomically validate mission capability and current lease
-- before writing this binding and authorizing a Windows command.
CREATE TABLE IF NOT EXISTS companion_mission_proposal_bindings (
 proposal_nonce TEXT PRIMARY KEY NOT NULL,
 lease_id TEXT NOT NULL,
 device_id TEXT NOT NULL,
 mission_id TEXT NOT NULL CHECK(mission_id IN ('00','01','02','03','04','05')),
 bound_at INTEGER NOT NULL CHECK(bound_at>0),
 FOREIGN KEY (lease_id) REFERENCES companion_mission_leases(lease_id),
 FOREIGN KEY (proposal_nonce) REFERENCES computer_signed_proposals(nonce)
);
CREATE INDEX IF NOT EXISTS idx_companion_mission_proposal_bindings_lease
 ON companion_mission_proposal_bindings(lease_id,bound_at);

CREATE TRIGGER IF NOT EXISTS trg_companion_mission_binding_identity BEFORE INSERT ON companion_mission_proposal_bindings WHEN NOT EXISTS (SELECT 1 FROM companion_mission_leases l JOIN computer_signed_proposals p ON p.nonce=NEW.proposal_nonce WHERE l.lease_id=NEW.lease_id AND l.device_id=NEW.device_id AND l.mission_id=NEW.mission_id AND p.device_id=NEW.device_id) BEGIN SELECT RAISE(ABORT,'COMPANION_BINDING_IDENTITY_MISMATCH'); END;
CREATE TRIGGER IF NOT EXISTS trg_companion_mission_binding_immutable BEFORE UPDATE ON companion_mission_proposal_bindings BEGIN SELECT RAISE(ABORT,'COMPANION_BINDING_IMMUTABLE'); END;

-- Prevent deleting provenance and re-binding a previously accepted command.
CREATE TRIGGER IF NOT EXISTS trg_companion_mission_binding_no_delete BEFORE DELETE ON companion_mission_proposal_bindings BEGIN SELECT RAISE(ABORT,'COMPANION_BINDING_DELETE_FORBIDDEN'); END;
