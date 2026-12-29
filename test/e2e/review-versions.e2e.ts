import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { cfpSchema } from "../../src/shared/cfps";

import { mutate, reviewVersions, signIn, signedInUserId } from "./support";

const idSchema = z.object({ id: z.string() });

// Intent: combined QA report findings C05 (walking talk replaced by a motorcycle talk,
// reversed checkbox) and H18 (stale tab keeps its draft, three queued outcomes on reopen).
test("shows what changed before a review, outcome or reopening is committed", async ({
  page,
}) => {
  const suffix = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const slug = `browser-review-versions-${suffix}`;
  const organizerEmail = `browser-versions-owner-${suffix}@example.com`;
  const submitterEmail = `browser-versions-submitter-${suffix}@example.com`;
  await page.goto("/");
  await signIn(page, organizerEmail, "Open my board");
  await mutate(page.request, "events.create", {
    name: "Movement Conference",
    slug,
    startsOn: "2028-08-10",
    endsOn: "2028-08-12",
    timezone: "Europe/Berlin",
  });
  const track = await mutate(
    page.request,
    "tracks.create",
    { slug, name: "Movement" },
    idSchema,
  );
  const cfp = await mutate(
    page.request,
    "cfps.createDraft",
    {
      slug,
      name: "Movement CFP",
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

  const submitterPage = await openSeparateBrowser(page, submitterEmail);
  const draftOwnerUserId = await signedInUserId(submitterPage.request);
  const submit = (title: string) =>
    mutate(
      submitterPage.request,
      "submissions.submit",
      {
        slug,
        cfpId: cfp.id,
        clientDraftId: crypto.randomUUID(),
        draftOwnerUserId,
        title,
        abstract: `${title}, told by the people who do it.`,
        format: "Talk",
        trackId: track.id,
        proposedSpeakers: [{ name: "Robin Speaker", email: submitterEmail }],
        customAnswers: {},
      },
      idSchema,
    );
  // One after another, because the board lists proposals in submission order.
  const walking = await submit("Walking the city");
  const cycling = await submit("Cycling to work");
  const rowing = await submit("Rowing at dawn");
  const replaceTalk = (title: string, expectedRevision: number) =>
    mutate(submitterPage.request, "submissions.updateOwn", {
      submissionId: walking.id,
      expectedRevision,
      title,
      abstract: `${title}, told by the people who do it.`,
      format: "Talk",
      trackId: track.id,
      customAnswers: {},
    });

  await page.goto(`/events/${slug}/review/assignments`);
  const walkingRow = proposal(page, "Walking the city");
  await walkingRow
    .getByLabel("Reviewer for Walking the city")
    .selectOption({ index: 1 });
  await walkingRow.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(walkingRow.getByText("not scored")).toBeVisible();
  await mutate(page.request, "reviews.openRound", { slug });

  const olderTab = await page.context().newPage();
  await olderTab.goto(`/events/${slug}/review/my-reviews`);
  const olderCard = proposal(olderTab, "Walking the city");
  await olderCard
    .getByLabel("Private reviewer comment")
    .fill("First thoughts.");
  await page.goto(`/events/${slug}/review/my-reviews`);
  const card = proposal(page, "Walking the city");
  await card.getByLabel("Score").selectOption("2");
  await card.getByLabel("Private reviewer comment").fill("Final thoughts.");
  await card.getByRole("button", { name: "Save review" }).click();
  await expect(card.getByRole("status")).toHaveText("Review saved");

  await olderCard.getByRole("button", { name: "Save review" }).click();
  await expect(
    olderCard.getByText("Saved: score 2", { exact: true }),
  ).toBeVisible();
  await expect(olderCard.getByLabel("Private reviewer comment")).toHaveValue(
    "First thoughts.",
  );
  await expect(
    olderCard.getByRole("button", { name: "Update review" }),
  ).toBeDisabled();
  await olderCard
    .getByRole("button", { name: "Continue with my draft" })
    .click();
  await olderCard.getByRole("button", { name: "Update review" }).click();
  await expect(olderCard.getByRole("status")).toHaveText("Review saved");
  await olderTab.close();

  await mutate(page.request, "reviews.closeRound", {
    slug,
    allowMissingReviews: true,
  });
  for (const [submissionId, status] of [
    [walking.id, "accept_queued"],
    [cycling.id, "accept_queued"],
    [rowing.id, "decline_queued"],
  ] as const) {
    await mutate(page.request, "decisions.queue", {
      slug,
      submissionId,
      status,
      ...(await reviewVersions(page.request, slug, submissionId)),
    });
  }
  await page.goto(`/events/${slug}/review/decisions`);
  const include = "Include in this publication";
  const cyclingRow = proposal(page, "Cycling to work");
  await proposal(page, "Walking the city").getByLabel(include).check();
  await cyclingRow.getByLabel(include).check();
  await expect(page.getByText("Publish 2 selected outcomes")).toBeVisible();

  await cyclingRow
    .getByLabel("Internal outcome")
    .selectOption("decline_queued");
  await expect(
    cyclingRow.getByText(
      "Selection cleared because the proposal or its outcome changed.",
    ),
  ).toBeVisible();
  await expect(cyclingRow.getByLabel(include)).not.toBeChecked();
  await expect(page.getByText("Publish 1 selected outcome")).toBeVisible();

  await replaceTalk("Motorcycle stunt demo", 1);
  await page.getByRole("button", { name: "Publish decisions" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "A selected proposal or outcome changed, so nothing was published. Check the current versions, then select them again.",
  );
  const replacedRow = proposal(page, "Motorcycle stunt demo");
  await expect(replacedRow.getByLabel(include)).toHaveCount(0);
  await expect(page.getByText("Publish 0 selected outcomes")).toBeVisible();
  await replacedRow
    .getByRole("button", { name: "Keep queued acceptance" })
    .click();
  await expect(replacedRow.getByLabel(include)).not.toBeChecked();

  await page.goto(`/events/${slug}/review`);
  await expect(
    proposal(page, "Motorcycle stunt demo").getByText(
      "not counted, scored an earlier version",
    ),
  ).toBeVisible();
  await page.getByRole("button", { name: "Reopen round" }).click();
  const dialog = page.getByRole("dialog", {
    name: "Reopen this review round?",
  });
  await expect(dialog.getByRole("listitem")).toHaveText([
    "Motorcycle stunt demo · queued acceptance",
    "Cycling to work · queued decline",
    "Rowing at dawn · queued decline",
  ]);
  await dialog.getByRole("button", { name: "Cancel" }).click();
  await expect(page.getByText("Reviewing is closed.")).toBeVisible();
  await page.getByRole("button", { name: "Reopen round" }).click();
  await dialog
    .getByRole("button", { name: "Reopen and remove 3 outcomes" })
    .click();
  await expect(
    page.getByRole("button", { name: "Close reviewing" }),
  ).toBeVisible();

  await page.goto(`/events/${slug}/review/my-reviews`);
  const staleCard = proposal(page, "Motorcycle stunt demo");
  await expect(
    staleCard.getByText("You scored an earlier version of this proposal"),
  ).toBeVisible();
  await staleCard
    .getByLabel("Private reviewer comment")
    .fill("Written while the talk changed again.");
  await replaceTalk("Motorcycle maintenance", 2);
  await staleCard.getByRole("button", { name: "Update review" }).click();
  const changedCard = proposal(page, "Motorcycle maintenance");
  await expect(changedCard.getByLabel("Private reviewer comment")).toHaveValue(
    "Written while the talk changed again.",
  );
  await changedCard
    .getByRole("button", { name: "I have read the current version" })
    .click();
  await changedCard.getByRole("button", { name: "Update review" }).click();
  await expect(changedCard.getByRole("status")).toHaveText("Review saved");
});

function proposal(page: Page, title: string) {
  return page
    .locator(".review-proposal")
    .filter({ has: page.getByRole("heading", { name: title }) });
}

async function openSeparateBrowser(page: Page, email: string): Promise<Page> {
  const context = await page
    .context()
    .browser()
    ?.newContext({
      baseURL: new URL(page.url()).origin,
    });
  if (!context) throw new Error("Expected a browser");
  const separate = await context.newPage();
  await separate.goto("/sign-in");
  await signIn(separate, email, "Open my board");
  return separate;
}
