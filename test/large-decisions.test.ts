import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  count,
  createLargeEvent,
  expectNothingStored,
  mutate,
  proposalInput,
  queueDecisions,
  read,
  storedRows,
  submit,
} from "./large-event";
import { callTrpc, signIn } from "./support";

// Intent: the combined QA report's finding that publication failed from the
// 21st decision, and its ask that no partial result or repeat message remains.
const boardSchema = z.object({
  submissions: z.array(
    z.object({ id: z.string(), decision: z.object({ status: z.string() }) }),
  ),
});

describe("large decision publications", () => {
  test.each([20, 21, 100, 101])(
    "publishes %i decisions once, with one message per recipient",
    async (size) => {
      const owner = await signIn(
        `decisions-${size}-owner@example.com`,
        `198.51.100.${size}`,
      );
      const applicant = await signIn(
        `decisions-${size}-applicant@example.com`,
        `203.0.113.${size}`,
      );
      const event = await createLargeEvent(owner.cookie, `decisions-${size}`);
      const submissionIds: string[] = [];
      for (let number = 1; number <= size; number += 1) {
        submissionIds.push(
          await submit(applicant.cookie, proposalInput(event, number)),
        );
      }
      const selections = await queueDecisions(event, submissionIds, (index) =>
        index % 3 === 2 ? "decline_queued" : "accept_queued",
      );
      const accepted = selections.filter(
        ({ expectedStatus }) => expectedStatus === "accept_queued",
      ).length;

      expect(
        await mutate(
          "decisions.publish",
          { slug: event.slug, selections },
          owner.cookie,
        ),
      ).toEqual({ published: size });

      const eventId = "(SELECT id FROM events WHERE slug = ?)";
      expect(
        await count(
          `SELECT COUNT(*) AS count FROM decision_publications WHERE event_id = ${eventId}`,
          event.slug,
        ),
      ).toBe(1);
      const board = await read(
        "reviews.organizerBoard",
        { slug: event.slug },
        boardSchema,
        owner.cookie,
      );
      const statuses = new Map(
        board.submissions.map(({ id, decision }) => [id, decision.status]),
      );
      expect(submissionIds.map((id) => statuses.get(id))).toEqual(
        submissionIds.map((_, index) =>
          index % 3 === 2 ? "declined" : "accepted",
        ),
      );
      expect(
        await count(
          `SELECT COUNT(*) AS count FROM program_items WHERE event_id = ${eventId}`,
          event.slug,
        ),
      ).toBe(accepted);
      // Each proposal reaches its applicant and its one invited speaker.
      const messages = `FROM communications INNER JOIN communication_delivery_work ON communication_delivery_work.communication_id = communications.id WHERE event_id = ${eventId} AND purpose LIKE 'decision_%'`;
      expect(
        await count(`SELECT COUNT(*) AS count ${messages}`, event.slug),
      ).toBe(size * 2);
      expect(
        await count(
          `SELECT COUNT(*) AS count FROM (SELECT DISTINCT submission_id, destination ${messages})`,
          event.slug,
        ),
      ).toBe(size * 2);

      const published = await storedRows();
      const repeated = await callTrpc(
        "decisions.publish",
        { slug: event.slug, selections },
        owner.cookie,
      );
      expect(repeated.status).toBe(409);
      expect(await storedRows()).toEqual(published);
    },
    60_000,
  );

  test("stores nothing whichever of 21 decisions fails, then publishes on retry", async () => {
    const owner = await signIn("rollback-owner@example.com");
    const applicant = await signIn("rollback-applicant@example.com");
    const event = await createLargeEvent(owner.cookie, "decision-rollback");
    const submissionIds: string[] = [];
    for (let number = 1; number <= 21; number += 1) {
      submissionIds.push(
        await submit(applicant.cookie, proposalInput(event, number)),
      );
    }
    const input = {
      slug: event.slug,
      selections: await queueDecisions(
        event,
        submissionIds,
        () => "accept_queued",
      ),
    };
    for (const [table, rows] of [
      ["decision_publication_items", 21],
      ["program_items", 21],
      ["communications", 42],
      ["review_audit_events", 21],
    ] as const) {
      const positions =
        table === "decision_publication_items"
          ? Array.from({ length: rows }, (_, index) => index)
          : [0, rows - 1];
      for (const after of positions) {
        await expectNothingStored(table, after, () =>
          callTrpc("decisions.publish", input, owner.cookie),
        );
      }
    }
    expect(await mutate("decisions.publish", input, owner.cookie)).toEqual({
      published: 21,
    });
  }, 60_000);
});
