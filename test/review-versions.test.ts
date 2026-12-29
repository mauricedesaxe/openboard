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
  joinAsReviewer,
  myReviews,
  queuedOutcomes,
  queueOutcome,
  readReviewBoard,
  saveScore,
  succeed,
} from "./review-support";
import { callTrpc, signIn, testEnvironment } from "./support";

// Intent: finding H18, "reject stale review saves without losing drafts".
test("refuses a review written against an older review or proposal", async () => {
  const event = await createReviewEvent("two-tabs");
  const { owner, reviewer, slug, walking } = event;
  const { id: assignmentId } = await succeed(
    assign(event, walking, reviewer.userId),
    idSchema,
  );
  await succeed(callTrpc("reviews.openRound", { slug }, owner.cookie));
  await succeed(
    saveScore(reviewer.cookie, assignmentId, {
      score: 2,
      comment: "Final thoughts.",
      expectedRevision: 0,
      expectedSubmissionRevision: 1,
    }),
  );

  const olderTab = await saveScore(reviewer.cookie, assignmentId, {
    score: 4,
    comment: "First thoughts.",
    expectedRevision: 0,
    expectedSubmissionRevision: 1,
  });
  expect(olderTab.status).toBe(409);
  await editProposal(event, walking, "Motorcycle stunt demo");
  const olderProposal = await saveScore(reviewer.cookie, assignmentId, {
    score: 4,
    comment: "First thoughts.",
    expectedRevision: 1,
    expectedSubmissionRevision: 1,
  });
  expect(olderProposal.status).toBe(409);
  expect(await myReviews(slug, reviewer.cookie)).toMatchObject([
    {
      submission: { revision: 2 },
      review: {
        score: 2,
        comment: "Final thoughts.",
        revision: 1,
        stale: true,
      },
    },
  ]);

  await succeed(
    saveScore(reviewer.cookie, assignmentId, {
      score: 1,
      comment: "Not the talk I walked with.",
      expectedRevision: 1,
      expectedSubmissionRevision: 2,
    }),
  );
  expect(
    boardSubmission(await readReviewBoard(owner.cookie, slug), walking).review,
  ).toMatchObject({ completed: 1, average: 1 });
  const history = await testEnvironment.DB.prepare(
    "SELECT action, detail_json AS detail FROM review_history_events WHERE submission_id = ?",
  )
    .bind(walking)
    .all<{ action: string; detail: string }>();
  expect(
    history.results.map(({ action, detail }) => ({
      action,
      detail: z.json().parse(JSON.parse(detail)),
    })),
  ).toEqual([
    {
      action: "score_replaced",
      detail: { assignmentId, score: 2, submissionRevision: 1 },
    },
  ]);
});

// Intent: finding H08, "exclude known authors and claimed speakers in assignment and
// scoring; detect later claims, flag historical conflicts".
test("keeps owners and claimed speakers from scoring their own talk", async () => {
  const event = await createReviewEvent("own-talk");
  const { owner, reviewer, slug } = event;
  const submitterEmail = `${slug}-submitter@example.com`;
  await joinAsReviewer(slug, owner, event.submitter, submitterEmail);
  expect(
    (await assign(event, event.walking, event.submitter.userId)).status,
  ).toBe(409);

  const speaker = await signIn(`${slug}-speaker@example.com`);
  await joinAsReviewer(slug, owner, speaker, `${slug}-speaker@example.com`);
  const talk = await event.submit(
    "Skating backwards",
    event.submitter,
    `${slug}-speaker@example.com`,
  );
  const { id: assignmentId } = await succeed(
    assign(event, talk, speaker.userId),
    idSchema,
  );
  const independent = await succeed(
    assign(event, talk, reviewer.userId),
    idSchema,
  );
  await succeed(callTrpc("reviews.openRound", { slug }, owner.cookie));
  for (const [cookie, id, score] of [
    [speaker.cookie, assignmentId, 5],
    [reviewer.cookie, independent.id, 2],
  ] as const) {
    await succeed(
      saveScore(cookie, id, {
        score,
        comment: null,
        expectedRevision: 0,
        expectedSubmissionRevision: 1,
      }),
    );
  }
  expect(
    boardSubmission(await readReviewBoard(owner.cookie, slug), talk).review
      .average,
  ).toBe(3.5);

  await succeed(
    callTrpc(
      "submissionSpeakerInvitations.accept",
      { secret: await invitationSecret(`${slug}-speaker@example.com`) },
      speaker.cookie,
    ),
  );

  const board = await readReviewBoard(owner.cookie, slug);
  const claimed = boardSubmission(board, talk);
  expect(claimed.authorReviewerIds.toSorted()).toEqual(
    [event.submitter.userId, speaker.userId].toSorted(),
  );
  expect((await assign(event, talk, speaker.userId)).status).toBe(409);
  expect(claimed.review).toMatchObject({
    assigned: 1,
    completed: 1,
    average: 2,
  });
  expect(
    claimed.review.assignments.find(({ id }) => id === assignmentId),
  ).toMatchObject({ score: 5, author: true, counted: false });
  expect(
    (
      await saveScore(speaker.cookie, assignmentId, {
        score: 4,
        comment: null,
        expectedRevision: 1,
        expectedSubmissionRevision: 1,
      })
    ).status,
  ).toBe(409);
  expect(await myReviews(slug, speaker.cookie)).toMatchObject([
    { author: true, review: { score: 5, excluded: true } },
  ]);

  // The owner ruled that a score counts again once its writer is no longer a speaker.
  const speakerRow = await testEnvironment.DB.prepare(
    "SELECT id FROM submission_speakers WHERE submission_id = ? AND claimed_user_id = ?",
  )
    .bind(talk, speaker.userId)
    .first<{ id: string }>();
  await succeed(
    callTrpc(
      "submissions.addSpeaker",
      {
        submissionId: talk,
        name: "Alex Replacement",
        email: `${slug}-replacement@example.com`,
      },
      event.submitter.cookie,
    ),
  );
  await succeed(
    callTrpc(
      "submissions.removeSpeaker",
      { submissionId: talk, speakerId: speakerRow?.id },
      event.submitter.cookie,
    ),
  );
  expect(
    boardSubmission(await readReviewBoard(owner.cookie, slug), talk).review,
  ).toMatchObject({ completed: 2, average: 3.5 });
});

// Intent: finding H18, "preview the impact before reopening or revoking; keep audit
// history distinct from active scores", with its three queued outcomes.
test("removes only the outcomes and scores that were explained first", async () => {
  const event = await createReviewEvent("explained-removal");
  const { owner, reviewer, slug, walking, cycling, rowing } = event;
  const { id: assignmentId } = await succeed(
    assign(event, walking, reviewer.userId),
    idSchema,
  );
  await succeed(callTrpc("reviews.openRound", { slug }, owner.cookie));
  await closeRound(event);
  await succeed(queueOutcome(owner.cookie, slug, walking, "accept_queued"));
  await succeed(queueOutcome(owner.cookie, slug, cycling, "decline_queued"));
  const explained = queuedOutcomes(await readReviewBoard(owner.cookie, slug));
  await succeed(queueOutcome(owner.cookie, slug, rowing, "accept_queued"));

  const unexplained = await callTrpc(
    "reviews.reopenRound",
    { slug, explainedOutcomes: explained },
    owner.cookie,
  );
  expect(unexplained.status).toBe(409);
  const kept = await readReviewBoard(owner.cookie, slug);
  expect(kept.round.state).toBe("closed");
  expect(kept.submissions.map(({ decision }) => decision.status)).toEqual([
    "accept_queued",
    "decline_queued",
    "accept_queued",
  ]);

  await succeed(
    callTrpc(
      "reviews.reopenRound",
      { slug, explainedOutcomes: queuedOutcomes(kept) },
      owner.cookie,
    ),
  );
  const reopened = await readReviewBoard(owner.cookie, slug);
  expect(reopened.round.state).toBe("open");
  expect(
    reopened.submissions.map(({ decision }) => [
      decision.status,
      decision.cleared,
    ]),
  ).toEqual([
    ["pending", "accept_queued"],
    ["pending", "decline_queued"],
    ["pending", "accept_queued"],
  ]);
  await succeed(queueOutcome(owner.cookie, slug, rowing, "accept_queued"));
  await succeed(queueOutcome(owner.cookie, slug, rowing, "pending"));
  const chosen = await readReviewBoard(owner.cookie, slug);
  expect(boardSubmission(chosen, rowing).decision.cleared).toBeNull();
  expect(boardSubmission(chosen, walking).decision.cleared).toBe(
    "accept_queued",
  );

  await succeed(
    saveScore(reviewer.cookie, assignmentId, {
      score: 3,
      comment: "Saved while the organizer was deciding.",
      expectedRevision: 0,
      expectedSubmissionRevision: 1,
    }),
  );
  const revoke = (expectedRevision: number) =>
    callTrpc(
      "reviews.revokeAssignment",
      { slug, assignmentId, expectedRevision },
      owner.cookie,
    );
  expect((await revoke(0)).status).toBe(409);
  expect(
    boardSubmission(await readReviewBoard(owner.cookie, slug), walking).review
      .average,
  ).toBe(3);
  await succeed(revoke(1));
  expect(
    boardSubmission(await readReviewBoard(owner.cookie, slug), walking).review,
  ).toMatchObject({
    assigned: 0,
    average: null,
    assignments: [],
    history: [{ id: assignmentId, score: 3 }],
  });
});

// Intent: the same H18 rule for revoking a whole reviewer role.
test("keeps a reviewer role when their counted scores changed after the preview", async () => {
  const event = await createReviewEvent("explained-role");
  const { owner, reviewer, slug, walking } = event;
  const { id: assignmentId } = await succeed(
    assign(event, walking, reviewer.userId),
    idSchema,
  );
  await succeed(callTrpc("reviews.openRound", { slug }, owner.cookie));
  await succeed(
    saveScore(reviewer.cookie, assignmentId, {
      score: 3,
      comment: null,
      expectedRevision: 0,
      expectedSubmissionRevision: 1,
    }),
  );
  const role = await testEnvironment.DB.prepare(
    "SELECT id FROM event_roles WHERE user_id = ? AND role = 'reviewer'",
  )
    .bind(reviewer.userId)
    .first<{ id: string }>();
  const revoke = (scores: number) =>
    callTrpc(
      "eventTeam.revokeRole",
      { slug, roleId: role?.id, explainedImpact: { assignments: 1, scores } },
      owner.cookie,
    );

  expect((await revoke(0)).status).toBe(409);
  expect(await myReviews(slug, reviewer.cookie)).toHaveLength(1);
  await succeed(revoke(1));
  expect(await myReviews(slug, reviewer.cookie)).toEqual([]);
});
