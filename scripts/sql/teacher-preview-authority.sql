-- Dedicated qualification-only authority store. No production binding.
-- An empty store is STOPPED. Only the authenticated operator of this isolated
-- database may append the explicitly scoped admission/STOP events.
CREATE TABLE IF NOT EXISTS teacher_preview_authority_event (
  seq INTEGER PRIMARY KEY AUTOINCREMENT,
  state TEXT NOT NULL CHECK(state IN ('ACTIVE','STOPPED')),
  repository TEXT,
  branch TEXT,
  target_sha TEXT,
  request_id TEXT,
  request_sha256 TEXT,
  admitted_at INTEGER NOT NULL,
  expires_at INTEGER,
  owner_control_version INTEGER,
  owner_control_revision TEXT,
  CHECK (admitted_at > 0),
  CHECK ((state = 'STOPPED' AND repository IS NULL AND branch IS NULL
    AND target_sha IS NULL AND request_id IS NULL AND request_sha256 IS NULL AND expires_at IS NULL
    AND owner_control_version IS NULL AND owner_control_revision IS NULL)
    OR (state = 'ACTIVE' AND repository IS NOT NULL AND branch IS NOT NULL
    AND target_sha IS NOT NULL AND request_id IS NOT NULL AND request_sha256 IS NOT NULL
    AND owner_control_version IS NOT NULL AND owner_control_version > 0
    AND owner_control_revision IS NOT NULL AND length(owner_control_revision) = 64
    AND expires_at IS NOT NULL AND expires_at > admitted_at AND expires_at - admitted_at <= 900000))
);
CREATE TRIGGER IF NOT EXISTS teacher_preview_authority_fixed_history_update
BEFORE UPDATE ON teacher_preview_authority_event
BEGIN SELECT RAISE(ABORT, 'TEACHER_AUTHORITY_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS teacher_preview_authority_fixed_history_delete
BEFORE DELETE ON teacher_preview_authority_event
BEGIN SELECT RAISE(ABORT, 'TEACHER_AUTHORITY_APPEND_ONLY'); END;
-- REPLACE can delete an existing row without invoking DELETE triggers when
-- recursive_triggers is OFF. Refuse duplicate sequences before insertion,
-- independently of that connection setting, and enforce append ordering on
-- the final assigned sequence (including an explicitly supplied rowid).
CREATE TRIGGER IF NOT EXISTS teacher_preview_authority_no_replace
BEFORE INSERT ON teacher_preview_authority_event
WHEN EXISTS (SELECT 1 FROM teacher_preview_authority_event WHERE seq = NEW.seq)
BEGIN SELECT RAISE(ABORT, 'TEACHER_AUTHORITY_APPEND_ONLY'); END;
CREATE TRIGGER IF NOT EXISTS teacher_preview_authority_monotonic_sequence
AFTER INSERT ON teacher_preview_authority_event
WHEN NEW.seq <= 0 OR EXISTS (SELECT 1 FROM teacher_preview_authority_event WHERE seq > NEW.seq)
BEGIN SELECT RAISE(ABORT, 'TEACHER_AUTHORITY_APPEND_ONLY'); END;
