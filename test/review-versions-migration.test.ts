import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";

// vitest.config.ts binds these for this file only, so the generated Env type lacks them.
const { MIGRATION_DB: database, ...migrations } = env as unknown as {
  MIGRATION_DB: D1Database;
  REVIEW_VERSIONS_BASE_MIGRATIONS: Parameters<typeof applyD1Migrations>[1];
  REVIEW_VERSIONS_MIGRATION: Parameters<typeof applyD1Migrations>[1];
};

const proposalChangedAt = 2_000;

// Intent: combined QA report finding C05, "flag stale scores rather than silently
// counting them" and "do not change published history", for rows an earlier release wrote.
test("dates existing reviews and outcomes only when they were saved after the proposal's last change", async () => {
  await applyD1Migrations(database, migrations.REVIEW_VERSIONS_BASE_MIGRATIONS);
  await database.batch([
    ...["owner", "submitter", "reviewer", "late-reviewer"].map((id) =>
      database
        .prepare(
          "INSERT INTO user (id, name, email, email_verified, created_at, updated_at) VALUES (?1, ?1, ?1 || '@example.com', 1, 0, 0)",
        )
        .bind(id),
    ),
    database.prepare(
      "INSERT INTO events (id, slug, name, starts_on, ends_on, timezone, owner_user_id, created_at, updated_at) VALUES ('event', 'event', 'Event', '2027-08-10', '2027-08-12', 'UTC', 'owner', 0, 0)",
    ),
    ...["reviewer", "late-reviewer", "submitter"].map((id) =>
      database
        .prepare(
          "INSERT INTO event_roles (id, event_id, user_id, role, granted_by_user_id, created_at) VALUES (?1 || '-role', 'event', ?1, 'reviewer', 'owner', 0)",
        )
        .bind(id),
    ),
    database.prepare(
      "INSERT INTO tracks (id, event_id, name, position, created_at, updated_at) VALUES ('track', 'event', 'Track', 0, 0, 0)",
    ),
    database.prepare(
      "INSERT INTO cfps (id, event_id, name, deadline, status, formats_json, custom_fields_json, created_at, updated_at) VALUES ('cfp', 'event', 'CFP', '2099-01-01T00:00:00Z', 'open', '[\"Talk\"]', '[]', 0, 0)",
    ),
    database.prepare(
      "INSERT INTO review_rounds (id, event_id, cfp_id, name, status, created_at, updated_at) VALUES ('round', 'event', 'cfp', 'Round', 'open', 0, 0)",
    ),
    ...["edited", "published"].map((id) =>
      database
        .prepare(
          "INSERT INTO submissions (id, event_id, cfp_id, cfp_revision, owner_user_id, client_draft_id, track_id, title, abstract, format, status, revision, created_at, updated_at) VALUES (?1, 'event', 'cfp', 0, 'submitter', ?1, 'track', ?1, 'Abstract', 'Talk', 'active', 2, 0, ?2)",
        )
        .bind(id, proposalChangedAt),
    ),
    database
      .prepare(
        "INSERT INTO decisions (id, submission_id, status, revision, created_at, updated_at) VALUES ('edited-decision', 'edited', 'accept_queued', 1, 0, ?)",
      )
      .bind(proposalChangedAt - 1),
    database
      .prepare(
        "INSERT INTO decisions (id, submission_id, status, revision, created_at, updated_at) VALUES ('published-decision', 'published', 'accepted', 2, 0, ?)",
      )
      .bind(proposalChangedAt + 1),
    ...(
      [
        ["before-edit", "edited", "reviewer", proposalChangedAt - 1],
        ["after-edit", "edited", "late-reviewer", proposalChangedAt + 1],
        ["own-talk", "edited", "submitter", proposalChangedAt + 1],
        ["published-review", "published", "reviewer", proposalChangedAt + 1],
      ] as const
    ).flatMap(([id, submissionId, reviewer, savedAt]) => [
      database
        .prepare(
          "INSERT INTO reviewer_assignments (id, event_id, review_round_id, submission_id, reviewer_user_id, assigned_by_user_id, created_at) VALUES (?, 'event', 'round', ?, ?, 'owner', 0)",
        )
        .bind(id, submissionId, reviewer),
      database
        .prepare(
          "INSERT INTO reviews (id, assignment_id, score, comment, created_at, updated_at) VALUES (?1, ?1, 4, NULL, ?2, ?2)",
        )
        .bind(id, savedAt),
    ]),
  ]);

  await applyD1Migrations(database, migrations.REVIEW_VERSIONS_MIGRATION);

  const reviews = await database
    .prepare(
      `SELECT reviews.id, submission_revision AS version, counted_reviews.score AS counted
       FROM reviews LEFT JOIN counted_reviews ON counted_reviews.assignment_id = reviews.assignment_id
       ORDER BY reviews.id`,
    )
    .all();
  expect(reviews.results).toEqual([
    { id: "after-edit", version: 2, counted: 4 },
    { id: "before-edit", version: null, counted: null },
    { id: "own-talk", version: 2, counted: null },
    { id: "published-review", version: null, counted: null },
  ]);
  const decisions = await database
    .prepare(
      "SELECT id, status, submission_revision AS version FROM decisions ORDER BY id",
    )
    .all();
  expect(decisions.results).toEqual([
    { id: "edited-decision", status: "accept_queued", version: null },
    { id: "published-decision", status: "accepted", version: null },
  ]);
});
