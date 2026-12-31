import { availableParallelism } from "node:os";
import path from "node:path";

import { cloudflareTest, readD1Migrations } from "@cloudflare/vitest-plugin";
import { defineConfig, type Plugin } from "vitest/config";

// Vitest starts one worker per core but one. On 32 cores that many made a 2 second
// test take over 5 seconds in all four measured runs, and saved only 10 seconds.
const mostWorkers = 8;

// The limit is there to end a test that hangs. Vitest's 5 seconds also ended tests
// that usually take 0.5 to 2 seconds, when other work held a 32-core computer.
const testTimeout = 20_000;

const limitWorkers: Plugin = {
  name: "openboard:limit-workers",
  configureVitest({ project, vitest }) {
    // Watch mode starts one worker per two cores, so on 9 to 15 cores this limit
    // would raise its count.
    const coresPerWorker = vitest.config.watch ? 2 : 1;
    if (availableParallelism() > mostWorkers * coresPerWorker) {
      project.config.maxWorkers ??= mostWorkers;
    }
  },
};

export default defineConfig(async () => {
  const migrations = await readD1Migrations(
    path.join(import.meta.dirname, "migrations"),
  );
  const replacementGuardMigration = migrations.filter(
    ({ name }) => name === "0025_invitation_replacement_guard.sql",
  );
  const submissionRevisionMigration = migrations.filter(
    ({ name }) => name === "0026_submission_revision.sql",
  );
  const agendaBaseMigrations = migrations.filter(
    ({ name }) => name < "0028_finalize_agenda_publications.sql",
  );
  const agendaFinalizationMigration = migrations.filter(
    ({ name }) => name === "0028_finalize_agenda_publications.sql",
  );
  const agendaDeliveryBaseMigrations = migrations.filter(
    ({ name }) => name <= "0029_published_schedule_calendar_work.sql",
  );
  const agendaDeliveryRecipientMigration = migrations.filter(
    ({ name }) => name === "0030_agenda_delivery_recipients.sql",
  );
  const agendaDeliveryClaimMigration = migrations.filter(
    ({ name }) => name === "0031_agenda_delivery_claims.sql",
  );
  const templatedCommunicationsMigration = migrations.filter(
    ({ name }) =>
      name === "0033_templated_communications.sql" ||
      name === "0034_harden_communication_delivery.sql",
  );
  const cfpRevisionsBaseMigrations = migrations.filter(
    ({ name }) => name < "0048_cfp_revisions.sql",
  );
  const cfpRevisionsMigration = migrations.filter(
    ({ name }) => name === "0048_cfp_revisions.sql",
  );
  const eventOwnerRolesMigration = migrations.filter(
    ({ name }) => name === "0040_backfill_event_owner_roles.sql",
  );
  const reviewVersionsBaseMigrations = migrations.filter(
    ({ name }) => name < "0047_review_versions.sql",
  );
  const reviewVersionsMigration = migrations.filter(
    ({ name }) => name === "0047_review_versions.sql",
  );

  return {
    plugins: [
      limitWorkers,
      cloudflareTest({
        wrangler: { configPath: "./wrangler.test.jsonc" },
        miniflare: {
          bindings: {
            AGENDA_BASE_MIGRATIONS: agendaBaseMigrations,
            AGENDA_DELIVERY_BASE_MIGRATIONS: agendaDeliveryBaseMigrations,
            AGENDA_DELIVERY_RECIPIENT_MIGRATION:
              agendaDeliveryRecipientMigration,
            AGENDA_DELIVERY_CLAIM_MIGRATION: agendaDeliveryClaimMigration,
            AGENDA_FINALIZATION_MIGRATION: agendaFinalizationMigration,
            CFP_REVISIONS_BASE_MIGRATIONS: cfpRevisionsBaseMigrations,
            CFP_REVISIONS_MIGRATION: cfpRevisionsMigration,
            EVENT_OWNER_ROLES_MIGRATION: eventOwnerRolesMigration,
            REVIEW_VERSIONS_BASE_MIGRATIONS: reviewVersionsBaseMigrations,
            REVIEW_VERSIONS_MIGRATION: reviewVersionsMigration,
            REPLACEMENT_GUARD_MIGRATION: replacementGuardMigration,
            SUBMISSION_REVISION_MIGRATION: submissionRevisionMigration,
            TEMPLATED_COMMUNICATIONS_MIGRATION:
              templatedCommunicationsMigration,
            TEST_MIGRATIONS: migrations,
          },
        },
      }),
    ],
    test: {
      testTimeout,
      globalSetup: ["./test/keep-databases-in-memory.ts"],
      setupFiles: ["./test/apply-migrations.ts"],
    },
  };
});
