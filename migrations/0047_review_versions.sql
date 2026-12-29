ALTER TABLE reviews ADD COLUMN revision INTEGER NOT NULL DEFAULT 1;
ALTER TABLE reviews ADD COLUMN submission_revision INTEGER;
ALTER TABLE decisions ADD COLUMN submission_revision INTEGER;
ALTER TABLE decision_publication_items ADD COLUMN submission_revision INTEGER;
ALTER TABLE decision_publication_items ADD COLUMN counted_reviews INTEGER;
ALTER TABLE decision_publication_items ADD COLUMN average_score REAL;

-- A write later than the proposal's last change is the best evidence old rows hold
-- that it saw the current text; a save from a tab opened before that change cannot be
-- told apart. Every other write stays NULL, which reads as "version unknown" and is
-- flagged. Published outcomes are left alone so their history reads as it did.
UPDATE reviews SET submission_revision = (
  SELECT submissions.revision
  FROM reviewer_assignments
  INNER JOIN submissions ON submissions.id = reviewer_assignments.submission_id
  INNER JOIN decisions ON decisions.submission_id = submissions.id
  WHERE reviewer_assignments.id = reviews.assignment_id
    AND decisions.status NOT IN ('accepted', 'declined')
    AND submissions.updated_at < reviews.updated_at
);

UPDATE decisions SET submission_revision = (
  SELECT submissions.revision
  FROM submissions
  WHERE submissions.id = decisions.submission_id
    AND submissions.updated_at < decisions.updated_at
)
WHERE status IN ('accept_queued', 'decline_queued');

CREATE VIEW submission_authors AS
SELECT id AS submission_id, owner_user_id AS user_id FROM submissions
UNION
SELECT submission_id, claimed_user_id AS user_id
FROM submission_speakers
WHERE claimed_user_id IS NOT NULL AND removed_at IS NULL;

CREATE VIEW counted_reviews AS
SELECT
  reviewer_assignments.id AS assignment_id,
  reviewer_assignments.submission_id AS submission_id,
  reviews.score AS score
FROM reviews
INNER JOIN reviewer_assignments
  ON reviewer_assignments.id = reviews.assignment_id
INNER JOIN submissions
  ON submissions.id = reviewer_assignments.submission_id
WHERE reviewer_assignments.revoked_at IS NULL
  AND reviews.submission_revision = submissions.revision
  AND NOT EXISTS (
    SELECT 1 FROM submission_authors
    WHERE submission_authors.submission_id = reviewer_assignments.submission_id
      AND submission_authors.user_id = reviewer_assignments.reviewer_user_id
  );

CREATE TRIGGER reviewer_assignments_forbid_authors
BEFORE INSERT ON reviewer_assignments
WHEN EXISTS (
  SELECT 1 FROM submission_authors
  WHERE submission_authors.submission_id = NEW.submission_id
    AND submission_authors.user_id = NEW.reviewer_user_id
)
BEGIN
  SELECT RAISE(ABORT, 'reviewer_is_author');
END;

CREATE TRIGGER reviews_forbid_authors_insert
BEFORE INSERT ON reviews
WHEN EXISTS (
  SELECT 1 FROM reviewer_assignments
  INNER JOIN submission_authors
    ON submission_authors.submission_id = reviewer_assignments.submission_id
    AND submission_authors.user_id = reviewer_assignments.reviewer_user_id
  WHERE reviewer_assignments.id = NEW.assignment_id
)
BEGIN
  SELECT RAISE(ABORT, 'reviewer_is_author');
END;

CREATE TRIGGER reviews_forbid_authors_update
BEFORE UPDATE OF score, comment ON reviews
WHEN EXISTS (
  SELECT 1 FROM reviewer_assignments
  INNER JOIN submission_authors
    ON submission_authors.submission_id = reviewer_assignments.submission_id
    AND submission_authors.user_id = reviewer_assignments.reviewer_user_id
  WHERE reviewer_assignments.id = NEW.assignment_id
)
BEGIN
  SELECT RAISE(ABORT, 'reviewer_is_author');
END;

-- A NULL version is accepted because the previous release keeps serving between this
-- migration and the deploy; the review it writes stays uncounted until saved again.
CREATE TRIGGER reviews_require_current_submission_insert
BEFORE INSERT ON reviews
WHEN NEW.submission_revision IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM reviewer_assignments
    INNER JOIN submissions ON submissions.id = reviewer_assignments.submission_id
    WHERE reviewer_assignments.id = NEW.assignment_id
      AND submissions.revision = NEW.submission_revision
  )
BEGIN
  SELECT RAISE(ABORT, 'stale_review_submission');
END;

CREATE TRIGGER reviews_require_current_submission_update
BEFORE UPDATE OF score, comment ON reviews
WHEN NEW.submission_revision IS NOT NULL
  AND NOT EXISTS (
    SELECT 1 FROM reviewer_assignments
    INNER JOIN submissions ON submissions.id = reviewer_assignments.submission_id
    WHERE reviewer_assignments.id = NEW.assignment_id
      AND submissions.revision = NEW.submission_revision
  )
BEGIN
  SELECT RAISE(ABORT, 'stale_review_submission');
END;

DROP TRIGGER IF EXISTS decision_publication_items_require_current_queue;

CREATE TRIGGER decision_publication_items_require_current_queue
BEFORE INSERT ON decision_publication_items
WHEN NOT EXISTS (
  SELECT 1
  FROM decision_publications
  INNER JOIN review_rounds
    ON review_rounds.id = decision_publications.review_round_id
    AND review_rounds.event_id = decision_publications.event_id
  INNER JOIN decisions ON decisions.id = NEW.decision_id
  INNER JOIN submissions
    ON submissions.id = decisions.submission_id
    AND submissions.event_id = decision_publications.event_id
    AND submissions.cfp_id = review_rounds.cfp_id
  WHERE decision_publications.id = NEW.publication_id
    AND review_rounds.status = 'closed'
    AND submissions.status = 'active'
    AND decisions.revision = NEW.expected_revision
    AND decisions.status = CASE NEW.outcome
      WHEN 'accepted' THEN 'accept_queued'
      ELSE 'decline_queued'
    END
    -- NULL comes only from the previous release, until the deploy replaces it.
    AND (
      NEW.submission_revision IS NULL
      OR (
        submissions.revision = NEW.submission_revision
        AND decisions.submission_revision = NEW.submission_revision
      )
    )
)
BEGIN
  SELECT RAISE(ABORT, 'stale_decision_publication');
END;

CREATE TABLE review_history_events (
  id TEXT PRIMARY KEY NOT NULL,
  event_id TEXT NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  submission_id TEXT NOT NULL REFERENCES submissions(id) ON DELETE CASCADE,
  actor_user_id TEXT NOT NULL REFERENCES user(id),
  action TEXT NOT NULL CHECK (action IN ('outcome_cleared', 'score_replaced')),
  detail_json TEXT NOT NULL,
  created_at INTEGER NOT NULL
);

CREATE INDEX review_history_events_submission_id_idx
  ON review_history_events(submission_id);

-- A score given to an earlier version may have informed a decision, so re-scoring
-- the new version keeps it. The private comment is deliberately not copied.
CREATE TRIGGER reviews_keep_replaced_score
AFTER UPDATE OF score, comment ON reviews
WHEN OLD.submission_revision IS NOT NEW.submission_revision
BEGIN
  INSERT INTO review_history_events (
    id, event_id, submission_id, actor_user_id, action, detail_json, created_at
  )
  SELECT
    lower(hex(randomblob(16))), event_id, submission_id, reviewer_user_id,
    'score_replaced',
    json_object(
      'assignmentId', OLD.assignment_id,
      'score', OLD.score,
      'submissionRevision', OLD.submission_revision
    ),
    NEW.updated_at
  FROM reviewer_assignments
  WHERE id = NEW.assignment_id;
END;
