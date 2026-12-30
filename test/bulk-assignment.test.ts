import { expect, test } from "vitest";
import { z } from "zod";

import {
  count,
  createLargeEvent,
  expectNothingStored,
  inviteReviewer,
  mutate,
  proposalInput,
  submit,
} from "./large-event";
import { readReviewBoard } from "./review-support";
import { callTrpc, getResult, signIn, testEnvironment } from "./support";

// Intent: the approved bulk assignment plan, whose proof is 100 proposals and five
// reviewers, two of them authors, planned and written in one save.
const previewSchema = z.object({
  plan: z.object({
    assignments: z.array(
      z.object({ submissionId: z.string(), reviewerUserId: z.string() }),
    ),
    reviewers: z.array(
      z.object({
        reviewerUserId: z.string(),
        before: z.number(),
        added: z.number(),
      }),
    ),
    short: z.array(
      z.object({ submissionId: z.string(), reviewers: z.number() }),
    ),
    skipped: z.array(
      z.object({ submissionId: z.string(), reason: z.string() }),
    ),
  }),
  reviewers: z.record(z.string(), z.string()),
  proposals: z.record(z.string(), z.string()),
});

async function eventWithReviewers(slug: string, names: string[]) {
  const owner = await signIn(`${slug}-owner@example.com`);
  const event = await createLargeEvent(owner.cookie, slug);
  const reviewers = [];
  for (const name of names) {
    const email = `${slug}-${name}@example.com`;
    const person = await signIn(email);
    await inviteReviewer(event, person.cookie, email);
    reviewers.push({ ...person, email });
  }
  const applicant = await signIn(`${slug}-applicant@example.com`);
  return { event, reviewers, applicant };
}

const preview = async (slug: string, request: unknown, cookie: string) =>
  getResult(
    (await callTrpc("reviews.previewAssignmentPlan", { slug, request }, cookie))
      .body,
    previewSchema,
  );

test("assigns 100 proposals evenly between five reviewers, two of them authors", async () => {
  const { event, reviewers, applicant } = await eventWithReviewers(
    "bulk-even",
    ["ada", "bruno", "chloe", "dev", "erin"],
  );
  const [ada, bruno, chloe] = reviewers;
  if (!ada || !bruno || !chloe) throw new Error("Expected three reviewers");
  const authorByLastDigit = new Map([
    [0, ada],
    [5, bruno],
  ]);
  const written = new Map<string, string>();
  const ids: string[] = [];
  for (let number = 1; number <= 100; number += 1) {
    const author = authorByLastDigit.get(number % 10) ?? applicant;
    const id = await submit(author.cookie, proposalInput(event, number));
    if (author !== applicant) written.set(id, author.userId);
    ids.push(id);
  }
  // Chloe starts ahead by eight, so an even plan gives her fewer.
  for (const submissionId of ids.slice(0, 4).concat(ids.slice(5, 9))) {
    await mutate(
      "reviews.assign",
      { slug: event.slug, submissionId, reviewerUserId: chloe.userId },
      event.ownerCookie,
    );
  }
  const request = {
    kind: "even",
    reviewerUserIds: reviewers.map(({ userId }) => userId),
    reviewsPerProposal: 2,
    trackId: event.trackId,
  };
  const { plan, ...names } = await preview(
    event.slug,
    request,
    event.ownerCookie,
  );
  // 200 reviews for five people, eight of them already held by Chloe.
  expect(
    plan.reviewers.map(({ before, added }) => [before, before + added]),
  ).toEqual([
    [0, 40],
    [0, 40],
    [8, 40],
    [0, 40],
    [0, 40],
  ]);
  expect(plan.short).toEqual([]);
  expect(names.reviewers[ada.userId]).toBe(ada.email);
  expect(
    await count("SELECT COUNT(*) AS count FROM reviewer_assignments"),
  ).toBe(8);

  const save = (cookie = event.ownerCookie) =>
    callTrpc(
      "reviews.saveAssignmentPlan",
      { slug: event.slug, request, plan },
      cookie,
    );
  expect((await save(ada.cookie)).status).toBe(404);
  await expectNothingStored("reviewer_assignments", 57, () => save());

  expect(getResult((await save()).body, z.unknown())).toEqual({
    assigned: 192,
  });
  const board = await readReviewBoard(event.ownerCookie, event.slug);
  expect(board.submissions).toHaveLength(100);
  for (const { id, review } of board.submissions) {
    const assigned = review.assignments.map((row) => row.reviewerUserId);
    expect(new Set(assigned).size, id).toBe(2);
    expect(assigned, id).not.toContain(written.get(id));
  }
  expect((await save()).status).toBe(409);
}, 60_000);

test("assigns one reviewer to every ticked proposal they may review", async () => {
  const { event, reviewers, applicant } = await eventWithReviewers(
    "bulk-ticked",
    ["ada"],
  );
  const [ada] = reviewers;
  if (!ada) throw new Error("Expected a reviewer");
  const own = await submit(ada.cookie, proposalInput(event, 1));
  const held = await submit(applicant.cookie, proposalInput(event, 2));
  const gone = await submit(applicant.cookie, proposalInput(event, 3));
  const open = await submit(applicant.cookie, proposalInput(event, 4));
  const alsoOpen = await submit(applicant.cookie, proposalInput(event, 5));
  await mutate(
    "reviews.assign",
    { slug: event.slug, submissionId: held, reviewerUserId: ada.userId },
    event.ownerCookie,
  );
  await mutate(
    "submissions.withdrawOwn",
    { submissionId: gone },
    applicant.cookie,
  );
  const request = {
    kind: "ticked",
    reviewerUserId: ada.userId,
    submissionIds: [own, held, gone, open, alsoOpen],
  };
  const { plan, proposals } = await preview(
    event.slug,
    request,
    event.ownerCookie,
  );
  expect(plan.skipped).toEqual([
    { submissionId: own, reason: "author" },
    { submissionId: held, reason: "already_assigned" },
    { submissionId: gone, reason: "unavailable" },
  ]);
  expect(proposals[own]).toBe("Session 001");

  // Repairs a leak: a ticked id from another event came back with its title.
  const elsewhere = await eventWithReviewers("bulk-elsewhere", []);
  const foreign = await submit(
    elsewhere.applicant.cookie,
    proposalInput(elsewhere.event, 6),
  );
  const probe = await preview(
    event.slug,
    { ...request, submissionIds: [foreign] },
    event.ownerCookie,
  );
  expect(probe.plan.skipped).toEqual([
    { submissionId: foreign, reason: "unavailable" },
  ]);
  expect(probe.proposals).toEqual({});

  await mutate(
    "reviews.saveAssignmentPlan",
    { slug: event.slug, request, plan },
    event.ownerCookie,
  );
  const { results } = await testEnvironment.DB.prepare(
    "SELECT submission_id FROM reviewer_assignments WHERE reviewer_user_id = ?",
  )
    .bind(ada.userId)
    .all<{ submission_id: string }>();
  expect(results.map((row) => row.submission_id).sort()).toEqual(
    [held, open, alsoOpen].sort(),
  );
});
