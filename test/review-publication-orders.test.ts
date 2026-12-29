import { beforeAll, expect, test } from "vitest";

import { publishDecisions } from "../src/server/reviews/repository";
import { decisionPublicationSchema } from "../src/shared/reviews";

import {
  closeRound,
  database,
  databaseRacedBy,
  describeOrder,
  edit,
  ordersUpTo,
  queue,
  runInOrder,
  versions,
} from "./review-orders-support";
import { createReviewEvent, type ReviewEvent } from "./review-support";
import { testEnvironment } from "./support";

// Every order of the listed events runs against the real repository and D1 triggers.
// The rule comes from the combined QA report finding C05.

let event: ReviewEvent;

beforeAll(async () => {
  event = await createReviewEvent("publication-orders");
});

const publicationEvents = [
  {
    name: "edit selected talk",
    stillSelected: false,
    run: () => edit(event, event.walking),
  },
  {
    name: "queue same outcome again",
    stillSelected: false,
    run: () => queue(event, event.walking, "accept_queued"),
  },
  {
    name: "reverse outcome",
    stillSelected: false,
    run: () => queue(event, event.walking, "decline_queued"),
  },
  {
    name: "set outcome to pending",
    stillSelected: false,
    run: () => queue(event, event.walking, "pending"),
  },
  {
    name: "edit another talk",
    stillSelected: true,
    run: () => edit(event, event.rowing),
  },
  {
    name: "queue another talk",
    stillSelected: true,
    run: () => queue(event, event.rowing, "accept_queued"),
  },
];

// Rule: a publication happens whole, and only for the exact proposal and outcome
// versions selected, whether they change before the request or in its final write.
test.each(["before the request", "in the final write"] as const)(
  "publishes only untouched selections when changes land %s, in every order of up to three",
  async (moment) => {
    await closeRound(event);
    let published = 0;
    for (const order of ordersUpTo(3, publicationEvents)) {
      await queue(event, event.walking, "accept_queued");
      await queue(event, event.cycling, "decline_queued");
      const selections = await Promise.all(
        [event.walking, event.cycling].map(async (submissionId) => {
          const current = await versions(submissionId);
          return {
            submissionId,
            expectedStatus: current.status,
            expectedRevision: current.revision,
            expectedSubmissionRevision: current.submissionRevision,
          };
        }),
      );
      const interleave = () => runInOrder(order);
      if (moment === "before the request") await interleave();
      const result = await publishDecisions(
        moment === "in the final write"
          ? databaseRacedBy(interleave)
          : database,
        event.owner.userId,
        decisionPublicationSchema.parse({ slug: event.slug, selections }),
      );
      const untouched = order.every(({ stillSelected }) => stillSelected);
      expect(result.ok, describeOrder(order)).toBe(untouched);
      expect(await publicationRecords(), describeOrder(order)).toEqual(
        untouched
          ? { publications: 1, items: 2, programItems: 1, messages: 2 }
          : { publications: 0, items: 0, programItems: 0, messages: 0 },
      );
      if (untouched) {
        published += 1;
        await undoPublication();
      }
    }
    // Orders made only of the two events that leave the selection alone: 1 + 2 + 4 + 8.
    expect(published).toBe(15);
  },
  120_000,
);

function publicationRecords() {
  return testEnvironment.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM decision_publications) AS publications,
       (SELECT COUNT(*) FROM decision_publication_items) AS items,
       (SELECT COUNT(*) FROM program_items) AS programItems,
       (SELECT COUNT(*) FROM communications WHERE purpose LIKE 'decision_%') AS messages`,
  ).first();
}

// A real publication locks its round for good, so each case removes its own.
async function undoPublication() {
  await testEnvironment.DB.batch(
    [
      "DELETE FROM communications WHERE purpose LIKE 'decision_%'",
      "DELETE FROM review_audit_events",
      "DELETE FROM program_items",
      "DELETE FROM decision_publication_items",
      "DELETE FROM decision_publications",
      "UPDATE decisions SET status = 'pending' WHERE status IN ('accepted', 'declined')",
    ].map((statement) => testEnvironment.DB.prepare(statement)),
  );
}
