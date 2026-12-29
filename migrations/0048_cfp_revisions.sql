-- The deployed Worker keeps serving while this migration is applied, so its
-- statements must keep working: it never writes a revision column, and it
-- inserts submissions with cfp_revision set to cfps.updated_at.
ALTER TABLE cfps ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE cfps ADD COLUMN form_revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE submissions ADD COLUMN form_revision INTEGER;

-- revision advances with every organizer edit. form_revision advances only when
-- the questions an applicant answers change. Locking the structure on the first
-- submission advances neither.
CREATE TRIGGER cfps_advance_revisions
AFTER UPDATE OF name, deadline, status, formats_json, custom_fields_json ON cfps
WHEN NEW.name IS NOT OLD.name
  OR NEW.deadline IS NOT OLD.deadline
  OR NEW.status IS NOT OLD.status
  OR NEW.formats_json IS NOT OLD.formats_json
  OR NEW.custom_fields_json IS NOT OLD.custom_fields_json
BEGIN
  UPDATE cfps
  SET revision = OLD.revision + 1,
      form_revision = OLD.form_revision + (
        NEW.formats_json IS NOT OLD.formats_json
        OR NEW.custom_fields_json IS NOT OLD.custom_fields_json
      )
  WHERE id = NEW.id;
END;

DROP TRIGGER IF EXISTS submissions_authoritative_cfp;

CREATE TRIGGER submissions_authoritative_cfp
BEFORE INSERT ON submissions
WHEN NOT EXISTS (
  SELECT 1
  FROM cfps
  INNER JOIN tracks ON tracks.id = NEW.track_id
  WHERE cfps.id = NEW.cfp_id
    AND cfps.event_id = NEW.event_id
    AND cfps.status = 'open'
    AND CASE
      WHEN NEW.form_revision IS NULL THEN cfps.updated_at = NEW.cfp_revision
      ELSE cfps.form_revision = NEW.form_revision
    END
    AND julianday(cfps.deadline) > julianday('now')
    AND tracks.event_id = NEW.event_id
    AND tracks.archived_at IS NULL
)
BEGIN
  SELECT RAISE(ABORT, 'stale_cfp');
END;
