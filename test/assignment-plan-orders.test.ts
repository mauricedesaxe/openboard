import { beforeAll, expect, test } from "vitest";

import {
  previewAssignmentPlan,
  saveAssignmentPlan,
} from "../src/server/reviews/bulk-assignment";
import type { AssignmentRequest } from "../src/shared/assignment-plans";
import type { TrackId } from "../src/shared/cfps";
import { eventSchema } from "../src/shared/events";

import {
  closeRound,
  database,
  databaseRacedBy,
  edit,
  type InterleavedChange,
} from "./review-orders-support";
import {
  assign,
  createReviewEvent,
  joinAsReviewer,
  succeed,
  type ReviewEvent,
} from "./review-support";
import { callTrpc, signIn, testEnvironment } from "./support";

// Rule: a previewed plan is stored whole when nothing it rests on changed, and not at all
// otherwise. Intent: the approved bulk assignment plan, "a plan made on stale data is
// refused whole". Every pair of the listed changes runs against the real repository and D1.

type Change = InterleavedChange & { stale: boolean };

let event: ReviewEvent;
let second: ReviewEvent["owner"];
let request: AssignmentRequest;
let otherTrackId: string;

const run = (query: string, ...values: unknown[]) =>
  testEnvironment.DB.prepare(query)
    .bind(...values)
    .run();

beforeAll(async () => {
  event = await createReviewEvent("plan-orders");
  const email = "plan-orders-second@example.com";
  const { cookie, userId } = await signIn(email);
  second = { cookie, userId: eventSchema.shape.ownerUserId.parse(userId) };
  await joinAsReviewer(event.slug, event.owner, second, email);
  otherTrackId = crypto.randomUUID();
  await run(
    `INSERT INTO tracks (id, event_id, name, position, created_at, updated_at)
     SELECT ?, id, 'Culture', 1, 0, 0 FROM events WHERE slug = ?`,
    otherTrackId,
    event.slug,
  );
  request = {
    kind: "even",
    reviewerUserIds: [event.reviewer.userId, second.userId],
    reviewsPerProposal: 2,
    // The support created this track.
    trackId: event.trackId as TrackId,
  };
});

/** Walking has the owner as its one reviewer; nothing else is assigned. */
async function reset() {
  await testEnvironment.DB.batch(
    [
      "DELETE FROM reviewer_assignments",
      "DELETE FROM submissions WHERE title = 'Late arrival'",
      `UPDATE submissions SET status = 'active', withdrawn_at = NULL, track_id = '${event.trackId}'`,
      "UPDATE submission_speakers SET claimed_user_id = NULL",
      "UPDATE event_roles SET revoked_at = NULL",
      "UPDATE review_rounds SET status = 'draft', closed_at = NULL",
    ].map((query) => testEnvironment.DB.prepare(query)),
  );
  await succeed(assign(event, event.walking, event.owner.userId));
}

const changes: Change[] = [
  {
    name: "a title is edited",
    stale: false,
    run: () => edit(event, event.cycling),
  },
  {
    name: "one of the planned reviewers is assigned by hand",
    stale: true,
    run: async () => {
      await succeed(assign(event, event.rowing, second.userId));
    },
  },
  {
    name: "an assignment is revoked",
    stale: true,
    run: async () => {
      await run("UPDATE reviewer_assignments SET revoked_at = 1");
    },
  },
  {
    name: "a proposal arrives",
    stale: true,
    run: async () => {
      await event.submit(
        "Late arrival",
        event.submitter,
        "plan-orders-submitter@example.com",
      );
    },
  },
  {
    name: "a proposal is withdrawn",
    stale: true,
    run: async () => {
      await succeed(
        callTrpc(
          "submissions.withdrawOwn",
          { submissionId: event.cycling },
          event.submitter.cookie,
        ),
      );
    },
  },
  {
    name: "a proposal moves to another track",
    stale: true,
    run: async () => {
      await run(
        "UPDATE submissions SET track_id = ? WHERE id = ?",
        otherTrackId,
        event.cycling,
      );
    },
  },
  {
    name: "a planned reviewer becomes a speaker on a proposal",
    stale: true,
    run: async () => {
      await run(
        "UPDATE submission_speakers SET claimed_user_id = ? WHERE submission_id = ?",
        second.userId,
        event.rowing,
      );
    },
  },
  {
    name: "a planned reviewer loses access",
    stale: true,
    run: async () => {
      await run(
        "UPDATE event_roles SET revoked_at = 1 WHERE user_id = ?",
        second.userId,
      );
    },
  },
  { name: "the round closes", stale: true, run: () => closeRound(event) },
  {
    name: "the same plan is saved from another tab",
    stale: true,
    run: async () => {
      const { plan } = await preview();
      await saveAssignmentPlan(database, event.owner.userId, {
        slug: event.slug,
        request,
        plan,
      });
    },
  },
];
const nothing: Change = { name: "nothing", stale: false, run: async () => {} };

async function preview() {
  const result = await previewAssignmentPlan(database, event.owner.userId, {
    slug: event.slug,
    request,
  });
  if (!result.ok) throw new Error(result.error);
  return result.value;
}

async function activePairs() {
  const { results } = await testEnvironment.DB.prepare(
    `SELECT submission_id || ' ' || reviewer_user_id AS pair
     FROM reviewer_assignments WHERE revoked_at IS NULL`,
  ).all<{ pair: string }>();
  return results.map(({ pair }) => pair).sort();
}

test("stores a plan whole or not at all, whatever changes before and during its save", async () => {
  let stored = 0;
  let refused = 0;
  for (const beforeSave of [nothing, ...changes]) {
    // A plan already refused never reaches its write.
    for (const duringSave of beforeSave.stale
      ? [nothing]
      : [nothing, ...changes]) {
      const order = `${beforeSave.name}, then ${duringSave.name}`;
      await reset();
      const { plan } = await preview();
      await beforeSave.run();
      let present = await activePairs();
      const result = await saveAssignmentPlan(
        databaseRacedBy(async () => {
          await duringSave.run();
          present = await activePairs();
        }),
        event.owner.userId,
        { slug: event.slug, request, plan },
      );
      const stale = beforeSave.stale || duringSave.stale;
      expect(result.ok, order).toBe(!stale);
      const planned = plan.assignments.map(
        ({ submissionId, reviewerUserId }) =>
          `${submissionId} ${reviewerUserId}`,
      );
      expect(planned, order).toHaveLength(5);
      expect(await activePairs(), order).toEqual(
        stale ? present : [...present, ...planned].sort(),
      );
      if (stale) refused += 1;
      else stored += 1;
    }
  }
  expect({ stored, refused }).toEqual({ stored: 4, refused: 27 });
}, 60_000);
