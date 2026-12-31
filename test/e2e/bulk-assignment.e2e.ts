import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { cfpSchema } from "../../src/shared/cfps";

import { mutate, signedInUserId, signIn } from "./support";

const idSchema = z.object({ id: z.string() });

// Intent: the approved bulk assignment plan. An organizer previews counts per reviewer and
// the proposals still lacking one before anything is saved, a stale plan is refused whole,
// a count shows proposals with no reviewer, and ticked rows go to one reviewer.
test("previews, refuses and saves reviewer assignments for many proposals", async ({
  browser,
  page,
}) => {
  const suffix = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const slug = `browser-bulk-assignment-${suffix}`;
  const organizer = `browser-bulk-owner-${suffix}@example.com`;
  const colleague = `browser-bulk-colleague-${suffix}@example.com`;
  await page.goto("/");
  await signIn(page, organizer, "Open my board");
  await mutate(page.request, "events.create", {
    name: "Harbour Festival",
    slug,
    startsOn: "2028-08-10",
    endsOn: "2028-08-12",
    timezone: "Europe/Berlin",
  });
  const track = await mutate(
    page.request,
    "tracks.create",
    { slug, name: "City life" },
    idSchema,
  );
  const food = await mutate(
    page.request,
    "tracks.create",
    { slug, name: "Food" },
    idSchema,
  );
  const cfp = await mutate(
    page.request,
    "cfps.createDraft",
    {
      slug,
      name: "Harbour talks",
      deadline: "2028-05-01T00:00:00Z",
      formats: ["Talk"],
      customFields: [],
    },
    cfpSchema,
  );
  await mutate(page.request, "cfps.open", {
    slug,
    cfpId: cfp.id,
    expectedDeadline: cfp.deadline,
    name: cfp.name,
    deadline: cfp.deadline,
    formats: cfp.formats,
    customFields: cfp.customFields,
  });
  const colleaguePage = await (await browser.newContext()).newPage();
  await colleaguePage.goto("/");
  await signIn(colleaguePage, colleague, "Open my board");
  await mutate(page.request, "eventTeam.invite", {
    slug,
    email: colleague,
    role: "reviewer",
  });
  // The app has no page that shows captured mail.
  const invitation = await page.request.get(
    `/api/dev/invitation-secret?email=${encodeURIComponent(colleague)}`,
  );
  await mutate(
    colleaguePage.request,
    "invitations.accept",
    z.object({ secret: z.string() }).parse(await invitation.json()),
  );
  const submit = async (
    author: Page,
    title: string,
    email: string,
    trackId = track.id,
  ) =>
    mutate(
      author.request,
      "submissions.submit",
      {
        slug,
        cfpId: cfp.id,
        clientDraftId: crypto.randomUUID(),
        draftOwnerUserId: await signedInUserId(author.request),
        title,
        abstract: `${title}, told by the people who do it.`,
        format: "Talk",
        trackId,
        proposedSpeakers: [{ name: "Robin Speaker", email }],
        customAnswers: {},
      },
      idSchema,
    );
  // The event's owner is also its reviewer, so each person here has written a proposal.
  await submit(page, "Night ferries", organizer);
  const rowing = await submit(colleaguePage, "Rowing at dawn", colleague);
  await submit(colleaguePage, "Harbour lights", colleague);

  const kitchens = await submit(
    colleaguePage,
    "Dock kitchens",
    colleague,
    food.id,
  );
  await mutate(colleaguePage.request, "submissions.withdrawOwn", {
    submissionId: kitchens.id,
  });

  await page.goto(`/events/${slug}/review/assignments`);
  await expect(
    page.getByText("3 active proposals have no reviewer."),
  ).toBeVisible();
  const form = page.getByRole("form", { name: "Assign evenly" });
  // Food has only a withdrawn proposal, so a plan for it would cover nothing.
  await expect(form.getByLabel("Track").getByRole("option")).toHaveText([
    "All tracks",
    "City life",
  ]);
  await form.getByLabel(organizer).check();
  await form.getByLabel("Reviews per proposal").fill("1");
  await form.getByRole("button", { name: "Preview plan" }).click();
  const dialog = page.getByRole("dialog");
  await expect(
    dialog.getByRole("heading", { name: "Assign 2 reviews?" }),
  ).toBeVisible();
  await expect(dialog.getByRole("row", { name: organizer })).toHaveText(
    `${organizer}0+22`,
  );
  await expect(
    dialog.getByRole("heading", { name: "Still no reviewer: 1" }),
  ).toBeVisible();
  await expect(dialog.getByRole("listitem")).toHaveText("Night ferries");

  await mutate(page.request, "reviews.assign", {
    slug,
    submissionId: rowing.id,
    reviewerUserId: await signedInUserId(page.request),
  });
  await dialog.getByRole("button", { name: "Assign 2 reviews" }).click();
  await expect(form.getByRole("alert")).toContainText("nobody was assigned");
  await expect(page.getByRole("alert")).toHaveCount(1);
  await expect(
    page.getByText("2 active proposals have no reviewer."),
  ).toBeVisible();

  await form.getByRole("button", { name: "Preview plan" }).click();
  await dialog.getByRole("button", { name: "Assign 1 review" }).click();
  await expect(page.getByText("Reviewers assigned")).toBeVisible();
  await expect(
    page.getByText("1 active proposal has no reviewer."),
  ).toBeVisible();

  const tides = await submit(page, "Tide tables", organizer);
  await page.reload();
  for (const title of ["Night ferries", "Harbour lights", "Tide tables"]) {
    await page.getByLabel(`Tick to assign together: ${title}`).check();
  }
  const bar = page.getByRole("region", { name: "Ticked proposals" });
  await bar
    .getByLabel("Reviewer for ticked proposals")
    .selectOption({ label: colleague });
  await bar.getByRole("button", { name: "Preview", exact: true }).click();
  // The other assignment must come after this plan is made, or the plan includes it.
  await expect(
    dialog.getByRole("heading", { name: "Assign 2 reviews?" }),
  ).toBeVisible();
  await mutate(page.request, "reviews.assign", {
    slug,
    submissionId: tides.id,
    reviewerUserId: await signedInUserId(colleaguePage.request),
  });
  await dialog.getByRole("button", { name: "Assign 2 reviews" }).click();
  await expect(bar.getByRole("alert")).toContainText("nobody was assigned");
  await expect(page.getByRole("alert")).toHaveCount(1);
  await bar.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(dialog.getByRole("listitem")).toHaveText([
    "Harbour lights · listed on this proposal",
    "Tide tables · already assigned",
  ]);
  await dialog.getByRole("button", { name: "Assign 1 review" }).click();
  await expect(
    page.getByText("Every active proposal has a reviewer."),
  ).toBeVisible();
  await expect(bar).toBeHidden();

  await page.getByLabel("Tick to assign together: Night ferries").check();
  await bar
    .getByLabel("Reviewer for ticked proposals")
    .selectOption({ label: organizer });
  await mutate(page.request, "reviews.openRound", { slug });
  await mutate(page.request, "reviews.closeRound", {
    slug,
    allowMissingReviews: true,
  });
  await bar.getByRole("button", { name: "Preview", exact: true }).click();
  await expect(
    page.getByRole("region", { name: "Refused plan" }).getByRole("alert"),
  ).toContainText("must be open");
});
