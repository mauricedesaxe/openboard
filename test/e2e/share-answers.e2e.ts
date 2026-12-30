import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { cfpSchema } from "../../src/shared/cfps";

import { createEvent, mutate, signedInUserId, signIn } from "./support";

const idSchema = z.object({ id: z.string() });

// Intent: the approved plan for sharing answers with reviewers. A question starts
// unshared, an organizer can mark a typed one, the answer appears under the
// abstract for the reviewer, and the setting locks with the form.
test("shows a reviewer the typed answer an organizer chose to share", async ({
  page,
}) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-shared-answers-${suffix}`;
  const ownerEmail = `browser-shared-owner-${suffix}@example.com`;
  const applicantEmail = `browser-shared-applicant-${suffix}@example.com`;
  const reviewerEmail = `browser-shared-reviewer-${suffix}@example.com`;
  await page.goto("/");
  await signIn(page, ownerEmail, "Open my board");
  await createEvent(page, slug);
  const track = await mutate(
    page.request,
    "tracks.create",
    { slug, name: "Data" },
    idSchema,
  );
  const draft = await mutate(
    page.request,
    "cfps.createDraft",
    {
      slug,
      name: "Northwind call for talks",
      deadline: "2028-05-01T00:00:00Z",
      formats: ["Talk"],
      customFields: [
        {
          key: "prerequisites",
          label: "Prerequisites",
          type: "long_text",
          required: false,
        },
        {
          key: "past_talks",
          label: "Where have you spoken before?",
          type: "short_text",
          required: false,
        },
        {
          key: "outline",
          label: "Session outline",
          type: "file",
          required: false,
          acceptedTypes: ["application/pdf"],
          maxSizeMb: 1,
        },
      ],
    },
    cfpSchema,
  );

  await page.goto(`/events/${slug}/cfp/manage`);
  const switches = page.getByRole("checkbox", { name: "Show to reviewers" });
  await expect(switches).toHaveCount(2);
  await expect(switches.nth(0)).not.toBeChecked();
  await expect(switches.nth(1)).not.toBeChecked();
  await switches.nth(0).check();
  await page
    .getByRole("button", { name: "Publish CFP and open submissions" })
    .click();
  await expect(
    page.getByText("Public proposal form", { exact: true }),
  ).toBeVisible();
  await mutate(page.request, "eventTeam.invite", {
    slug,
    email: reviewerEmail,
    role: "reviewer",
  });

  await switchTo(page, applicantEmail);
  const submission = await mutate(
    page.request,
    "submissions.submit",
    {
      slug,
      cfpId: draft.id,
      clientDraftId: crypto.randomUUID(),
      draftOwnerUserId: await signedInUserId(page.request),
      title: "Postgres at the edge of its patience",
      abstract: "Locks, long transactions and a queue table.",
      format: "Talk",
      trackId: track.id,
      proposedSpeakers: [{ name: "Dana Whitlock", email: applicantEmail }],
      customAnswers: {
        prerequisites: "Can read a query plan.",
        past_talks: "Dana Whitlock, PGConf 2025",
      },
    },
    idSchema,
  );

  await switchTo(page, reviewerEmail);
  const reviewerUserId = await signedInUserId(page.request);
  // The invitation email is captured, not sent, so no page can show its secret.
  const invitation = await page.request.get(
    `/api/dev/invitation-secret?email=${encodeURIComponent(reviewerEmail)}`,
  );
  const { secret } = z
    .object({ secret: z.string() })
    .parse(await invitation.json());
  await mutate(page.request, "invitations.accept", { secret });

  await switchTo(page, ownerEmail);
  await mutate(page.request, "reviews.assign", {
    slug,
    submissionId: submission.id,
    reviewerUserId,
  });
  await page.goto(`/events/${slug}/cfp/manage`);
  const openCfp = page.locator(".cfp-builder").filter({
    has: page.locator(".status-open"),
  });
  const locked = openCfp.getByRole("checkbox", { name: "Show to reviewers" });
  await expect(locked.nth(0)).toBeChecked();
  await expect(locked.nth(0)).toBeDisabled();
  await expect(locked.nth(1)).not.toBeChecked();
  await expect(locked.nth(1)).toBeDisabled();

  await switchTo(page, reviewerEmail);
  await page.goto(`/events/${slug}/review/my-reviews`);
  const card = page.locator(".reviewer-card");
  await expect(card.getByRole("term")).toHaveText(["Prerequisites"]);
  await expect(card.getByRole("definition")).toHaveText([
    "Can read a query plan.",
  ]);
  await expect(page.getByText("PGConf 2025")).toHaveCount(0);
});

async function switchTo(page: Page, email: string) {
  await page.context().clearCookies();
  await page.goto("/sign-in");
  await signIn(page, email, "Open my board");
}
