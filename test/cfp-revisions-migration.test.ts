import { applyD1Migrations } from "cloudflare:test";
import { env } from "cloudflare:workers";
import { expect, test } from "vitest";

type Migrations = Parameters<typeof applyD1Migrations>[1];

// vitest.config.ts provides these bindings, which the Worker types do not list.
const { CFP_REVISIONS_BASE_MIGRATIONS, CFP_REVISIONS_MIGRATION, MIGRATION_DB } =
  env as unknown as {
    CFP_REVISIONS_BASE_MIGRATIONS: Migrations;
    CFP_REVISIONS_MIGRATION: Migrations;
    MIGRATION_DB: D1Database;
  };

test("keeps the previous Worker's CFP and submission writes working", async () => {
  // The migration runs before the new Worker replaces the live one.
  await applyD1Migrations(MIGRATION_DB, CFP_REVISIONS_BASE_MIGRATIONS);
  await MIGRATION_DB.batch(
    [
      `INSERT INTO user (id, name, email, email_verified, created_at, updated_at)
       VALUES ('owner', 'Owner', 'owner@example.com', 1, 0, 0)`,
      `INSERT INTO events (id, owner_user_id, name, slug, starts_on, ends_on, timezone, created_at, updated_at)
       VALUES ('event', 'owner', 'Harbor Conference', 'harbor', '2028-08-10', '2028-08-12', 'UTC', 0, 0)`,
      `INSERT INTO tracks (id, event_id, name, position, created_at, updated_at)
       VALUES ('track', 'event', 'Web systems', 0, 0, 0)`,
      `INSERT INTO cfps (id, event_id, name, deadline, status, formats_json, custom_fields_json, created_at, updated_at)
       VALUES ('cfp', 'event', 'Harbor CFP', '2028-07-01T09:00:00Z', 'open', '["Talk"]', '[]', 0, 1000)`,
    ].map((statement) => MIGRATION_DB.prepare(statement)),
  );
  await submitAsPreviousWorker("before", 1000);

  await applyD1Migrations(MIGRATION_DB, CFP_REVISIONS_MIGRATION);

  await submitAsPreviousWorker("after", 1000);
  await expect(submitAsPreviousWorker("stale", 999)).rejects.toThrow(
    /stale_cfp/,
  );
  await MIGRATION_DB.prepare(
    "UPDATE cfps SET structure_locked_at = 2000, updated_at = 2000 WHERE id = 'cfp'",
  ).run();
  expect(await revisions()).toEqual({ revision: 1, formRevision: 1 });

  await saveAsPreviousWorker("Renamed CFP", '["Talk"]');
  expect(await revisions()).toEqual({ revision: 2, formRevision: 1 });
  await saveAsPreviousWorker("Renamed CFP", '["Talk","Keynote"]');
  expect(await revisions()).toEqual({ revision: 3, formRevision: 2 });
});

function submitAsPreviousWorker(id: string, cfpRevision: number) {
  return MIGRATION_DB.prepare(
    `INSERT INTO submissions
     (id, event_id, cfp_id, cfp_revision, owner_user_id, client_draft_id,
      track_id, title, abstract, format, status, created_at, updated_at)
     VALUES (?, 'event', 'cfp', ?, 'owner', ?, 'track', 'Calm harbors',
             'How a small team keeps a harbor calm.', 'Talk', 'active', 0, 0)`,
  )
    .bind(id, cfpRevision, id)
    .run();
}

function saveAsPreviousWorker(name: string, formats: string) {
  return MIGRATION_DB.prepare(
    `UPDATE cfps
     SET name = ?, deadline = deadline, formats_json = ?,
         custom_fields_json = custom_fields_json, updated_at = updated_at + 1
     WHERE id = 'cfp'`,
  )
    .bind(name, formats)
    .run();
}

function revisions() {
  return MIGRATION_DB.prepare(
    "SELECT revision, form_revision AS formRevision FROM cfps WHERE id = 'cfp'",
  ).first();
}
