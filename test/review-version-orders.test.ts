import { beforeAll, expect, test } from "vitest";
import { z } from "zod";

import {
  reopenReviewRound,
  saveReview,
} from "../src/server/reviews/repository";
import {
  reviewerAssignmentIdSchema,
  type ReviewerAssignmentId,
} from "../src/shared/reviews";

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
import { createReviewEvent, succeed, type ReviewEvent } from "./review-support";
import { callTrpc, testEnvironment } from "./support";

// Every order of the listed events runs against the real repository and D1 triggers.
// Each rule comes from the combined QA report findings C05 and H18.

let event: ReviewEvent;
let assignmentId: ReviewerAssignmentId;

beforeAll(async () => {
  event = await createReviewEvent("version-orders");
  ({ id: assignmentId } = await succeed(
    callTrpc(
      "reviews.assign",
      {
        slug: event.slug,
        submissionId: event.walking,
        reviewerUserId: event.reviewer.userId,
      },
      event.owner.cookie,
    ),
    z.object({ id: reviewerAssignmentIdSchema }),
  ));
  await succeed(
    callTrpc("reviews.openRound", { slug: event.slug }, event.owner.cookie),
  );
});

type Tab = { review: number; submission: number; current: boolean };

async function openTab(): Promise<Tab> {
  const row = await testEnvironment.DB.prepare(
    "SELECT revision FROM reviews WHERE assignment_id = ?",
  )
    .bind(assignmentId)
    .first<{ revision: number }>();
  return {
    review: row?.revision ?? 0,
    submission: (await versions(event.walking)).submissionRevision,
    current: true,
  };
}

function saveFrom(tab: Tab, score: number) {
  return saveReview(database, event.reviewer.userId, {
    assignmentId,
    score,
    comment: null,
    expectedRevision: tab.review,
    expectedSubmissionRevision: tab.submission,
  });
}

// Rule: a review is saved only when its writer saw the latest saved review and the
// latest proposal, and only a score for the latest proposal counts.
test("saves a review only over what its writer has seen, in every order of up to four", async () => {
  const actions = [
    "tab one saves",
    "tab two saves",
    "tab one reloads",
    "tab two reloads",
    "owner edits",
  ] as const;
  let accepted = 0;
  let refused = 0;
  for (const order of ordersUpTo(4, actions)) {
    await testEnvironment.DB.prepare(
      "DELETE FROM reviews WHERE assignment_id = ?",
    )
      .bind(assignmentId)
      .run();
    const tabOne = await openTab();
    const tabTwo = { ...tabOne };
    const tabs = [tabOne, tabTwo];
    let savedScore: number | null = null;
    let countedScore: number | null = null;
    for (const [step, action] of order.entries()) {
      if (action === "owner edits") {
        await edit(event, event.walking);
        for (const tab of tabs) tab.current = false;
        countedScore = null;
        continue;
      }
      const tab = action.startsWith("tab one") ? tabOne : tabTwo;
      if (action.endsWith("reloads")) {
        Object.assign(tab, await openTab());
        continue;
      }
      const score = step + 1;
      const result = await saveFrom(tab, score);
      expect(result.ok, order.join(", ")).toBe(tab.current);
      if (!result.ok) {
        refused += 1;
        continue;
      }
      accepted += 1;
      savedScore = score;
      countedScore = score;
      for (const other of tabs) other.current = other === tab;
      tab.review = result.value.revision;
    }
    const stored = await testEnvironment.DB.prepare(
      `SELECT
         (SELECT score FROM reviews WHERE assignment_id = ?1) AS saved,
         (SELECT score FROM counted_reviews WHERE assignment_id = ?1) AS counted`,
    )
      .bind(assignmentId)
      .first();
    expect(stored, order.join(", ")).toEqual({
      saved: savedScore,
      counted: countedScore,
    });
  }
  expect(accepted).toBeGreaterThan(0);
  expect(refused).toBeGreaterThan(0);
}, 120_000);

const reopenEvents = [
  {
    name: "queue another talk",
    stillExplained: false,
    run: () => queue(event, event.rowing, "accept_queued"),
  },
  {
    name: "reverse outcome",
    stillExplained: false,
    run: () => queue(event, event.walking, "decline_queued"),
  },
  {
    name: "edit queued talk",
    stillExplained: true,
    run: () => edit(event, event.walking),
  },
];

// Rule: reopening removes only outcomes the organizer was shown, or removes nothing.
test.each(["before the request", "in the final write"] as const)(
  "reopens only when every removed outcome was explained and changes land %s, in every order of up to three",
  async (moment) => {
    for (const order of ordersUpTo(3, reopenEvents)) {
      await closeRound(event);
      await queue(event, event.walking, "accept_queued");
      await queue(event, event.cycling, "decline_queued");
      await queue(event, event.rowing, "pending");
      const explainedOutcomes = await Promise.all(
        [event.walking, event.cycling].map(async (submissionId) => ({
          submissionId,
          revision: (await versions(submissionId)).revision,
        })),
      );
      const interleave = () => runInOrder(order);
      if (moment === "before the request") await interleave();
      const result = await reopenReviewRound(
        moment === "in the final write"
          ? databaseRacedBy(interleave)
          : database,
        event.owner.userId,
        { slug: event.slug, explainedOutcomes },
      );
      const explained = order.every(({ stillExplained }) => stillExplained);
      expect(result.ok, describeOrder(order)).toBe(explained);
      const statuses = await Promise.all(
        [event.walking, event.cycling].map(
          async (id) => (await versions(id)).status,
        ),
      );
      expect(statuses, describeOrder(order)).toEqual(
        explained
          ? ["pending", "pending"]
          : [
              order.some(({ name }) => name === "reverse outcome")
                ? "decline_queued"
                : "accept_queued",
              "decline_queued",
            ],
      );
    }
  },
  120_000,
);
