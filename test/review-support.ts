import { expect } from "vitest";
import { z } from "zod";

import { cfpSchema } from "../src/shared/cfps";
import { eventSchema } from "../src/shared/events";
import { submissionIdSchema } from "../src/shared/submissions";

import { callTrpc, getResult, signIn, workerFetch } from "./support";

export const idSchema = z.object({ id: z.string() });
const decisionStatusSchema = z.enum([
  "pending",
  "accept_queued",
  "decline_queued",
  "accepted",
  "declined",
]);
const reviewBoardSchema = z.object({
  round: z.object({ state: z.string() }),
  reviewers: z.array(
    z.object({ id: z.string(), assigned: z.number(), completed: z.number() }),
  ),
  submissions: z.array(
    z.object({
      id: z.string(),
      title: z.string(),
      revision: z.number(),
      authorReviewerIds: z.array(z.string()),
      decision: z.object({
        status: decisionStatusSchema,
        revision: z.number(),
        stale: z.boolean(),
        cleared: decisionStatusSchema.nullable(),
      }),
      review: z.object({
        assigned: z.number(),
        completed: z.number(),
        average: z.number().nullable(),
        assignments: z.array(
          z.object({
            id: z.string(),
            reviewerUserId: z.string(),
            score: z.number().nullable(),
            revision: z.number(),
            stale: z.boolean(),
            author: z.boolean(),
            counted: z.boolean(),
          }),
        ),
        history: z.array(z.object({ id: z.string(), score: z.number() })),
      }),
    }),
  ),
});
export type ReviewBoard = z.infer<typeof reviewBoardSchema>;
type QueueStatus = "pending" | "accept_queued" | "decline_queued";

export async function readReviewBoard(
  cookie: string,
  slug: string,
): Promise<ReviewBoard> {
  return getResult(
    (await callTrpc("reviews.organizerBoard", { slug }, cookie, "query")).body,
    reviewBoardSchema,
  );
}

export function boardSubmission(board: ReviewBoard, submissionId: string) {
  const submission = board.submissions.find(({ id }) => id === submissionId);
  if (!submission) throw new Error("Expected the proposal on the board");
  return submission;
}

export async function queueOutcome(
  cookie: string,
  slug: string,
  submissionId: string,
  status: QueueStatus,
) {
  const submission = boardSubmission(
    await readReviewBoard(cookie, slug),
    submissionId,
  );
  return callTrpc(
    "decisions.queue",
    {
      slug,
      submissionId,
      status,
      expectedRevision: submission.decision.revision,
      expectedSubmissionRevision: submission.revision,
    },
    cookie,
  );
}

export function selectQueued(board: ReviewBoard, submissionIds: string[]) {
  return submissionIds.map((submissionId) => {
    const { decision, revision } = boardSubmission(board, submissionId);
    return {
      submissionId,
      expectedStatus: decision.status,
      expectedRevision: decision.revision,
      expectedSubmissionRevision: revision,
    };
  });
}

export function queuedOutcomes(board: ReviewBoard) {
  return board.submissions
    .filter(({ decision }) => decision.status.endsWith("_queued"))
    .map(({ id, decision }) => ({
      submissionId: id,
      revision: decision.revision,
    }));
}

export type Person = { cookie: string; userId: string };
const userIdSchema = eventSchema.shape.ownerUserId;

async function openCfp(slug: string, owner: Person) {
  const cfp = await succeed(
    callTrpc(
      "cfps.createDraft",
      {
        slug,
        name: "Share your work",
        deadline: "2027-04-30T21:59:00Z",
        formats: ["Talk"],
        customFields: [],
      },
      owner.cookie,
    ),
    cfpSchema,
  );
  await succeed(
    callTrpc(
      "cfps.open",
      {
        slug,
        cfpId: cfp.id,
        expectedDeadline: cfp.deadline,
        name: cfp.name,
        deadline: cfp.deadline,
        formats: cfp.formats,
        customFields: cfp.customFields,
      },
      owner.cookie,
    ),
  );
  return cfp.id;
}

async function signInPerson(email: string) {
  const { cookie, userId } = await signIn(email);
  return { cookie, userId: userIdSchema.parse(userId) };
}

// An event with an open CFP, one independent reviewer and three proposals.
export async function createReviewEvent(slug: string) {
  const owner = await signInPerson(`${slug}-owner@example.com`);
  const submitter = await signInPerson(`${slug}-submitter@example.com`);
  const reviewer = await signInPerson(`${slug}-reviewer@example.com`);
  await succeed(
    callTrpc(
      "events.create",
      {
        name: "Review Versions Conference",
        slug,
        startsOn: "2027-08-10",
        endsOn: "2027-08-12",
        timezone: "Europe/Berlin",
      },
      owner.cookie,
    ),
  );
  await joinAsReviewer(slug, owner, reviewer, `${slug}-reviewer@example.com`);
  const track = await succeed(
    callTrpc("tracks.create", { slug, name: "Movement" }, owner.cookie),
    idSchema,
  );
  const cfpId = await openCfp(slug, owner);
  const submit = async (title: string, author: Person, speakerEmail: string) =>
    (
      await succeed(
        callTrpc(
          "submissions.submit",
          {
            slug,
            cfpId,
            clientDraftId: crypto.randomUUID(),
            title,
            abstract: `${title}, told by the people who do it.`,
            format: "Talk",
            trackId: track.id,
            proposedSpeakers: [{ name: "Robin Speaker", email: speakerEmail }],
            customAnswers: {},
          },
          author.cookie,
        ),
        z.object({ id: submissionIdSchema }),
      )
    ).id;
  const submitterEmail = `${slug}-submitter@example.com`;
  return {
    slug,
    owner,
    submitter,
    reviewer,
    submit,
    trackId: track.id,
    walking: await submit("Walking the city", submitter, submitterEmail),
    cycling: await submit("Cycling to work", submitter, submitterEmail),
    rowing: await submit("Rowing at dawn", submitter, submitterEmail),
  };
}
export type ReviewEvent = Awaited<ReturnType<typeof createReviewEvent>>;

export async function joinAsReviewer(
  slug: string,
  owner: Person,
  person: Person,
  email: string,
) {
  await succeed(
    callTrpc(
      "eventTeam.invite",
      { slug, email, role: "reviewer" },
      owner.cookie,
    ),
  );
  await succeed(
    callTrpc(
      "invitations.accept",
      { secret: await invitationSecret(email) },
      person.cookie,
    ),
  );
}

export async function invitationSecret(email: string): Promise<string> {
  const response = await workerFetch(
    `/api/dev/invitation-secret?email=${encodeURIComponent(email)}`,
  );
  return z.object({ secret: z.string() }).parse(await response.json()).secret;
}

export async function editProposal(
  event: ReviewEvent,
  submissionId: string,
  title: string,
) {
  const board = await readReviewBoard(event.owner.cookie, event.slug);
  await succeed(
    callTrpc(
      "submissions.updateOwn",
      {
        submissionId,
        expectedRevision: boardSubmission(board, submissionId).revision,
        title,
        abstract: `${title}, told by the people who do it.`,
        format: "Talk",
        trackId: event.trackId,
        customAnswers: {},
      },
      event.submitter.cookie,
    ),
  );
}

export async function succeed(
  call: ReturnType<typeof callTrpc>,
): Promise<unknown>;
export async function succeed<T>(
  call: ReturnType<typeof callTrpc>,
  schema: z.ZodType<T>,
): Promise<T>;
export async function succeed(
  call: ReturnType<typeof callTrpc>,
  schema: z.ZodType = z.unknown(),
): Promise<unknown> {
  const response = await call;
  if ("error" in response.body) throw new Error(response.body.error.message);
  expect(response.status).toBe(200);
  return getResult(response.body, schema);
}

const myReviewsSchema = z.array(
  z.object({
    assignmentId: z.string(),
    author: z.boolean(),
    submission: z.object({ id: z.string(), revision: z.number() }),
    review: z
      .object({
        score: z.number(),
        comment: z.string().nullable(),
        revision: z.number(),
        stale: z.boolean(),
        excluded: z.boolean(),
      })
      .nullable(),
  }),
);

export async function assign(
  event: ReviewEvent,
  submissionId: string,
  userId: string,
) {
  return callTrpc(
    "reviews.assign",
    { slug: event.slug, submissionId, reviewerUserId: userId },
    event.owner.cookie,
  );
}

export async function saveScore(
  cookie: string,
  assignmentId: string,
  input: {
    score: number;
    comment: string | null;
    expectedRevision: number;
    expectedSubmissionRevision: number;
  },
) {
  return callTrpc("reviews.save", { assignmentId, ...input }, cookie);
}

export async function closeRound({ slug, owner }: ReviewEvent) {
  await succeed(
    callTrpc(
      "reviews.closeRound",
      { slug, allowMissingReviews: true },
      owner.cookie,
    ),
  );
}

export async function myReviews(slug: string, cookie: string) {
  return succeed(
    callTrpc("reviews.mine", { slug }, cookie, "query"),
    myReviewsSchema,
  );
}
