import { expect, test } from "vitest";
import { z } from "zod";

import {
  assign,
  boardSubmission,
  closeRound,
  createReviewEvent,
  editProposal,
  idSchema,
  invitationSecret,
  myReviews,
  queueOutcome,
  readReviewBoard,
  saveScore,
  selectQueued,
  succeed,
} from "./review-support";
import { callTrpc, testEnvironment } from "./support";

const remainingReviewsSchema = z.object({
  reviewer: z.object({ assigned: z.number(), remaining: z.number() }),
});

function publicationRecords(slug: string) {
  return testEnvironment.DB.prepare(
    `SELECT
       (SELECT COUNT(*) FROM decision_publications WHERE event_id = events.id) AS publications,
       (SELECT COUNT(*) FROM program_items
          INNER JOIN submissions ON submissions.id = program_items.submission_id
          WHERE submissions.event_id = events.id) AS programItems,
       (SELECT COUNT(*) FROM communications
          WHERE communications.event_id = events.id AND purpose LIKE 'decision_%') AS messages
     FROM events WHERE slug = ?`,
  )
    .bind(slug)
    .first();
}

// Intent: combined QA report finding C05, "bind reviews and publication to proposal
// content and outcome versions", with its walking talk replaced by a motorcycle talk.
test("refuses a selection made before the talk was replaced, then publishes a fresh one", async () => {
  const event = await createReviewEvent("replaced-talk");
  const { owner, reviewer, slug, walking } = event;
  const { id: assignmentId } = await succeed(
    assign(event, walking, reviewer.userId),
    idSchema,
  );
  await succeed(callTrpc("reviews.openRound", { slug }, owner.cookie));
  await succeed(
    saveScore(reviewer.cookie, assignmentId, {
      score: 5,
      comment: "Lovely walk.",
      expectedRevision: 0,
      expectedSubmissionRevision: 1,
    }),
  );
  await closeRound(event);
  await succeed(queueOutcome(owner.cookie, slug, walking, "accept_queued"));
  const seen = await readReviewBoard(owner.cookie, slug);
  expect(boardSubmission(seen, walking)).toMatchObject({
    decision: { status: "accept_queued", stale: false },
    review: { completed: 1, average: 5 },
  });

  await editProposal(event, walking, "Motorcycle stunt demo");

  const replaced = await readReviewBoard(owner.cookie, slug);
  expect(boardSubmission(replaced, walking)).toMatchObject({
    title: "Motorcycle stunt demo",
    decision: { status: "accept_queued", stale: true },
    review: {
      completed: 0,
      average: null,
      assignments: [{ score: 5, stale: true, counted: false }],
    },
  });
  for (const board of [seen, replaced]) {
    const refused = await callTrpc(
      "decisions.publish",
      { slug, selections: selectQueued(board, [walking]) },
      owner.cookie,
    );
    expect(refused.status).toBe(409);
  }
  expect(await publicationRecords(slug)).toEqual({
    publications: 0,
    programItems: 0,
    messages: 0,
  });

  await succeed(queueOutcome(owner.cookie, slug, walking, "accept_queued"));
  await succeed(
    callTrpc(
      "decisions.publish",
      {
        slug,
        selections: selectQueued(await readReviewBoard(owner.cookie, slug), [
          walking,
        ]),
      },
      owner.cookie,
    ),
  );
  expect(await publicationRecords(slug)).toEqual({
    publications: 1,
    programItems: 1,
    messages: 1,
  });
});

// Intent: "partial publication" and "do not change published history" in the same finding.
test("keeps a published average when the reviewer later loses access", async () => {
  const event = await createReviewEvent("published-average");
  const { owner, reviewer, slug, walking, cycling } = event;
  const { id: assignmentId } = await succeed(
    assign(event, walking, reviewer.userId),
    idSchema,
  );
  await succeed(callTrpc("reviews.openRound", { slug }, owner.cookie));
  await succeed(
    saveScore(reviewer.cookie, assignmentId, {
      score: 4,
      comment: null,
      expectedRevision: 0,
      expectedSubmissionRevision: 1,
    }),
  );
  await closeRound(event);
  for (const submissionId of [walking, cycling]) {
    await succeed(
      queueOutcome(owner.cookie, slug, submissionId, "accept_queued"),
    );
  }
  await succeed(
    callTrpc(
      "decisions.publish",
      {
        slug,
        selections: selectQueued(await readReviewBoard(owner.cookie, slug), [
          walking,
        ]),
      },
      owner.cookie,
    ),
  );
  const team = await succeed(
    callTrpc("eventTeam.list", { slug }, owner.cookie, "query"),
    z.object({
      roles: z.array(
        z.object({
          id: z.string(),
          userId: z.string(),
          impact: z.object({ assignments: z.number(), scores: z.number() }),
        }),
      ),
    }),
  );
  const role = team.roles.find(({ userId }) => userId === reviewer.userId);
  expect(role?.impact).toEqual({ assignments: 0, scores: 0 });
  await succeed(
    callTrpc(
      "eventTeam.revokeRole",
      { slug, roleId: role?.id, explainedImpact: role?.impact },
      owner.cookie,
    ),
  );

  const board = await readReviewBoard(owner.cookie, slug);
  expect(boardSubmission(board, walking)).toMatchObject({
    decision: { status: "accepted" },
    review: { completed: 1, average: 4 },
  });
  expect(boardSubmission(board, cycling).decision.status).toBe("accept_queued");
});

// Intent: "do not change published history" in finding C05, for an event published
// before versions were recorded, which migration 0047 leaves without them.
test("asks for no new review of an outcome published before versions were recorded", async () => {
  const event = await createReviewEvent("published-earlier");
  const { owner, reviewer, slug } = event;
  const talk = await event.submit(
    "Skating backwards",
    event.submitter,
    `${slug}-reviewer@example.com`,
  );
  const { id: assignmentId } = await succeed(
    assign(event, talk, reviewer.userId),
    idSchema,
  );
  await succeed(callTrpc("reviews.openRound", { slug }, owner.cookie));
  await succeed(
    saveScore(reviewer.cookie, assignmentId, {
      score: 4,
      comment: null,
      expectedRevision: 0,
      expectedSubmissionRevision: 1,
    }),
  );
  await closeRound(event);
  await succeed(queueOutcome(owner.cookie, slug, talk, "accept_queued"));
  await succeed(
    callTrpc(
      "decisions.publish",
      {
        slug,
        selections: selectQueued(await readReviewBoard(owner.cookie, slug), [
          talk,
        ]),
      },
      owner.cookie,
    ),
  );
  await testEnvironment.DB.batch([
    testEnvironment.DB.prepare(
      "UPDATE reviews SET submission_revision = NULL WHERE assignment_id = ?",
    ).bind(assignmentId),
    testEnvironment.DB.prepare(
      `UPDATE decision_publication_items
       SET submission_revision = NULL, counted_reviews = NULL, average_score = NULL
       WHERE decision_id = (SELECT id FROM decisions WHERE submission_id = ?)`,
    ).bind(talk),
  ]);

  const workspace = await succeed(
    callTrpc("events.workspace", { slug }, reviewer.cookie, "query"),
    remainingReviewsSchema,
  );
  expect(workspace.reviewer).toEqual({ assigned: 1, remaining: 0 });

  await succeed(
    callTrpc(
      "submissionSpeakerInvitations.accept",
      { secret: await invitationSecret(`${slug}-reviewer@example.com`) },
      reviewer.cookie,
    ),
  );
  expect(await myReviews(slug, reviewer.cookie)).toMatchObject([
    { author: true, review: { score: 4, stale: false, excluded: false } },
  ]);
  expect(
    boardSubmission(await readReviewBoard(owner.cookie, slug), talk).review
      .average,
  ).toBe(4);
});

// Intent: "do not change published history" in finding C05. Once an outcome is published
// the round stays locked, so a changed proposal leaves its reviewer nothing to redo.
test("counts a changed proposal as remaining only until the round is locked", async () => {
  const event = await createReviewEvent("locked-remaining");
  const { owner, reviewer, slug } = event;
  const speaker = `${slug}-speaker@example.com`;
  const published = await event.submit(
    "Bay swimming",
    event.submitter,
    speaker,
  );
  const changed = await event.submit("Cave diving", event.submitter, speaker);
  const assignments = [];
  for (const talk of [published, changed]) {
    assignments.push(
      await succeed(assign(event, talk, reviewer.userId), idSchema),
    );
  }
  await succeed(callTrpc("reviews.openRound", { slug }, owner.cookie));
  for (const { id } of assignments) {
    await succeed(
      saveScore(reviewer.cookie, id, {
        score: 4,
        comment: null,
        expectedRevision: 0,
        expectedSubmissionRevision: 1,
      }),
    );
  }
  await closeRound(event);
  await succeed(queueOutcome(owner.cookie, slug, published, "accept_queued"));
  await editProposal(event, changed, "Cave diving at night");
  const remaining = async () =>
    (
      await succeed(
        callTrpc("events.workspace", { slug }, reviewer.cookie, "query"),
        remainingReviewsSchema,
      )
    ).reviewer;
  expect(await remaining()).toEqual({ assigned: 2, remaining: 1 });

  await succeed(
    callTrpc(
      "decisions.publish",
      {
        slug,
        selections: selectQueued(await readReviewBoard(owner.cookie, slug), [
          published,
        ]),
      },
      owner.cookie,
    ),
  );
  expect(await remaining()).toEqual({ assigned: 2, remaining: 0 });
});
