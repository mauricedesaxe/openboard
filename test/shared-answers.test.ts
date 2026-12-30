import { expect, test } from "vitest";
import { z } from "zod";

import { cfpSchema } from "../src/shared/cfps";

import { idSchema, joinAsReviewer, succeed } from "./review-support";
import { callTrpc, signIn, testEnvironment } from "./support";

// Intent: the approved plan for sharing answers with reviewers. An organizer may
// mark any question, sharing is off by default, the server sends no unshared
// answer, name or address, and the setting locks with the other question edits.
const customFields = [
  {
    key: "level",
    label: "Audience level",
    type: "single_select",
    required: true,
    options: ["Beginner", "Experienced"],
    sharedWithReviewers: true,
  },
  {
    key: "prerequisites",
    label: "Prerequisites",
    type: "long_text",
    required: false,
    sharedWithReviewers: true,
  },
  {
    key: "past_talks",
    label: "Where have you spoken before?",
    type: "short_text",
    required: false,
  },
];
const addressOf = (role: string, slug: string) => `${slug}-${role}@example.com`;

test("sends a reviewer only the answers the organizer marked", async () => {
  const event = await reviewedProposal("shared-answers-marked", customFields);

  const { text, assignments } = await reviewerPayload(event);

  expect(assignments[0]?.submission.sharedAnswers).toEqual([
    { key: "level", label: "Audience level", answer: "Experienced" },
    {
      key: "prerequisites",
      label: "Prerequisites",
      answer: "Can read a query plan.\nHas run Postgres in production.",
    },
  ]);
  for (const unshared of [
    "past_talks",
    "Where have you spoken before?",
    "PGConf",
    "Dana Whitlock",
    addressOf("applicant", event.slug),
  ])
    expect(text).not.toContain(unshared);
});

test("shares nothing until a question is marked, then refuses to start once a proposal exists", async () => {
  const unmarked = customFields.map(({ key, label, type, ...field }) => ({
    key,
    label,
    type,
    required: field.required,
    ...("options" in field ? { options: field.options } : {}),
  }));
  const event = await reviewedProposal("shared-answers-default", unmarked);
  const before = await reviewerPayload(event);
  expect(before.assignments[0]?.submission.sharedAnswers).toEqual([]);
  expect(before.text).not.toContain("Experienced");

  const { cfp, owner, slug } = event;
  const update = await callTrpc(
    "cfps.updateDraft",
    {
      slug,
      cfpId: cfp.id,
      expectedDeadline: cfp.deadline,
      name: cfp.name,
      deadline: cfp.deadline,
      formats: cfp.formats,
      customFields,
    },
    owner.cookie,
  );

  expect(update.status).toBe(409);
  expect(
    (await reviewerPayload(event)).assignments[0]?.submission.sharedAnswers,
  ).toEqual([]);
});

type ReviewedProposal = Awaited<ReturnType<typeof reviewedProposal>>;

async function reviewedProposal(slug: string, fields: unknown[]) {
  const reviewerEmail = addressOf("reviewer", slug);
  const applicantEmail = addressOf("applicant", slug);
  const customAnswers = {
    level: "Experienced",
    prerequisites: "Can read a query plan.\nHas run Postgres in production.",
    past_talks: `Dana Whitlock (${applicantEmail}), PGConf 2025`,
  };
  const owner = await signIn(addressOf("owner", slug));
  const applicant = await signIn(applicantEmail);
  const reviewer = await signIn(reviewerEmail);
  await succeed(
    callTrpc(
      "events.create",
      {
        name: "Northwind Data Days",
        slug,
        startsOn: "2028-08-10",
        endsOn: "2028-08-12",
        timezone: "Europe/Berlin",
      },
      owner.cookie,
    ),
  );
  await joinAsReviewer(slug, owner, reviewer, reviewerEmail);
  const track = await succeed(
    callTrpc("tracks.create", { slug, name: "Data" }, owner.cookie),
    idSchema,
  );
  const cfp = await openCall(slug, owner.cookie, fields);
  const submission = await succeed(
    callTrpc(
      "submissions.submit",
      {
        slug,
        cfpId: cfp.id,
        clientDraftId: crypto.randomUUID(),
        title: "Postgres at the edge of its patience",
        abstract: "Locks, long transactions and a queue table.",
        format: "Talk",
        trackId: track.id,
        proposedSpeakers: [{ name: "Dana Whitlock", email: applicantEmail }],
        customAnswers,
      },
      applicant.cookie,
    ),
    idSchema,
  );
  const stored = await testEnvironment.DB.prepare(
    "SELECT answers_json FROM form_responses WHERE submission_id = ?",
  )
    .bind(submission.id)
    .first<{ answers_json: string }>();
  expect(JSON.parse(stored?.answers_json ?? "null")).toEqual(customAnswers);
  await succeed(
    callTrpc(
      "reviews.assign",
      { slug, submissionId: submission.id, reviewerUserId: reviewer.userId },
      owner.cookie,
    ),
  );
  return { slug, owner, reviewer, cfp };
}

async function openCall(slug: string, cookie: string, fields: unknown[]) {
  const draft = await succeed(
    callTrpc(
      "cfps.createDraft",
      {
        slug,
        name: "Northwind call for talks",
        deadline: "2028-05-01T00:00:00Z",
        formats: ["Talk"],
        customFields: fields,
      },
      cookie,
    ),
    cfpSchema,
  );
  return succeed(
    callTrpc(
      "cfps.open",
      {
        slug,
        cfpId: draft.id,
        expectedDeadline: draft.deadline,
        name: draft.name,
        deadline: draft.deadline,
        formats: draft.formats,
        customFields: draft.customFields,
      },
      cookie,
    ),
    cfpSchema,
  );
}

async function reviewerPayload({ slug, reviewer }: ReviewedProposal) {
  const assignments = await succeed(
    callTrpc("reviews.mine", { slug }, reviewer.cookie, "query"),
    z.array(
      z.looseObject({
        submission: z.looseObject({ sharedAnswers: z.array(z.unknown()) }),
      }),
    ),
  );
  expect(assignments).toHaveLength(1);
  return { text: JSON.stringify(assignments), assignments };
}
