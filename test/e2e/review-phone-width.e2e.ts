import { expect, test, type Locator, type Page } from "@playwright/test";
import { z } from "zod";

import { cfpSchema } from "../../src/shared/cfps";
import { NO_SAVED_REVIEW } from "../../src/shared/reviews";

import { mutate, reviewVersions, signedInUserId, signIn } from "./support";

const idSchema = z.object({ id: z.string() });

// The narrowest supported window, a phone, both sides of each width at which the review pages'
// stylesheet changes, and a desktop.
const WIDTHS = [320, 390, 480, 481, 574, 575, 800, 801, 1280];
const PAGES = ["review", "review/assignments", "review/decisions"];
const WINDOW_HEIGHT = 844;
const PHONE_WIDTH = 320;
const SCORE = 4;
// From this width the card shows its controls beside the proposal instead of below it.
const TWO_COLUMNS_FROM_PX = 801;
// Layout rounds edges to fractions of a pixel.
const ROUNDING_PX = 0.5;

// Intent: on the Assignments page, proposal cards fit the window below 575 px wide, with no
// sideways overflow of titles or reviewer controls; the other review pages show the same card.
// Each long word, file name and address here is one no window that narrow can hold.
test("fits review proposal cards inside narrow windows", async ({
  browser,
  page,
}) => {
  const suffix = `${Date.now()}${crypto.randomUUID().slice(0, 8)}`;
  const slug = `browser-review-width-${suffix}`;
  const organizer = `browser.review.width.organizer.${suffix}@example.com`;
  const colleague = `browser.review.width.colleague.${suffix}@example.com`;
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
  const cfp = await mutate(
    page.request,
    "cfps.createDraft",
    {
      slug,
      name: "Harbour talks",
      deadline: "2028-05-01T00:00:00Z",
      formats: ["Talk"],
      customFields: [
        {
          key: "outline",
          label: "Outline",
          type: "file",
          required: false,
          acceptedTypes: ["application/pdf"],
          maxSizeMb: 1,
        },
      ],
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
  const colleagueId = await signedInUserId(colleaguePage.request);
  const submit = async (title: string, fileName?: string) => {
    const clientDraftId = crypto.randomUUID();
    const draft = { slug, cfpId: cfp.id, clientDraftId };
    const outline = fileName
      ? await mutate(
          colleaguePage.request,
          "submissions.uploadFile",
          {
            ...draft,
            draftOwnerUserId: colleagueId,
            uploadId: crypto.randomUUID(),
            fieldKey: "outline",
            customAnswers: {},
            fileName,
            contentType: "application/pdf",
            contentBase64: btoa("%PDF-1.7 outline"),
          },
          idSchema,
        )
      : undefined;
    return mutate(
      colleaguePage.request,
      "submissions.submit",
      {
        ...draft,
        draftOwnerUserId: colleagueId,
        title,
        abstract: `${title}, told by the people who do it.`,
        format: "Talk",
        trackId: track.id,
        proposedSpeakers: [{ name: "Robin Speaker", email: colleague }],
        customAnswers: {},
        fileAnswers: outline ? { outline: outline.id } : {},
      },
      idSchema,
    );
  };
  const queues = await submit("What we learned from queues");
  const logistics = await submit(
    "Decentralisedharbourlogisticsinfrastructure for tomorrow",
    "Harbourlogisticsinfrastructureoutlinefinalversion.pdf",
  );
  const organizerId = await signedInUserId(page.request);
  const assign = (submissionId: string) =>
    mutate(
      page.request,
      "reviews.assign",
      { slug, submissionId, reviewerUserId: organizerId },
      idSchema,
    );
  await assign(queues.id);
  const logisticsReview = await assign(logistics.id);
  await submit("Ferry timetables");
  await mutate(page.request, "reviews.openRound", { slug });
  const { expectedSubmissionRevision } = await reviewVersions(
    page.request,
    slug,
    logistics.id,
  );
  await mutate(page.request, "reviews.save", {
    assignmentId: logisticsReview.id,
    expectedRevision: NO_SAVED_REVIEW,
    expectedSubmissionRevision,
    score: SCORE,
    comment: "Harbourlogisticsinfrastructureisthewholepoint of this talk.",
  });

  await page.setViewportSize({ width: PHONE_WIDTH, height: WINDOW_HEIGHT });
  await page.goto(`/events/${slug}/review/assignments`);
  const ferry = page
    .getByRole("article")
    .filter({ hasText: "Ferry timetables" });
  const tick = ferry.getByLabel("Tick to assign together: Ferry timetables");
  await tick.check();
  await expect(
    page.getByRole("region", { name: "Ticked proposals" }),
  ).toBeVisible();
  expect(await phoneLayoutFaults(ferry)).toEqual([]);
  await tick.uncheck();
  await ferry
    .getByLabel("Reviewer for Ferry timetables")
    .selectOption({ label: organizer });
  expect(await phoneLayoutFaults(ferry)).toEqual([]);
  await ferry.getByRole("button", { name: "Assign", exact: true }).click();
  await expect(ferry.getByText(`${organizer} · not scored`)).toBeVisible();
  expect(await phoneLayoutFaults(ferry)).toEqual([]);
  await ferry.getByRole("button", { name: "Revoke" }).click();
  await page
    .getByRole("dialog")
    .getByRole("button", { name: "Revoke assignment" })
    .click();
  await expect(ferry.getByRole("button", { name: "Revoke" })).toHaveCount(0);

  const overflowing: string[] = [];
  for (const path of [...PAGES, "review/my-reviews"]) {
    await page.goto(`/events/${slug}/${path}`);
    await expect(page.getByRole("article").first()).toBeVisible();
    overflowing.push(...(await cardsPastTheEdge(page, path)));
  }
  expect(overflowing).toEqual([]);
});

/** Names what lets the page scroll sideways, or a button in the card whose label wraps. A control
 * past the window's edge makes each click scroll the page sideways to reach it. */
async function phoneLayoutFaults(card: Locator): Promise<string[]> {
  return card.evaluate((element) => {
    const faults: string[] = [];
    const root = document.documentElement;
    if (root.scrollWidth > root.clientWidth || window.scrollX !== 0) {
      faults.push("page scrolls sideways");
    }
    for (const button of element.querySelectorAll("button")) {
      const range = document.createRange();
      range.selectNodeContents(button);
      const rects = [...range.getClientRects()];
      const lines = new Set(rects.map(({ top }) => Math.round(top))).size;
      if (lines > 1) faults.push(`${button.textContent} on ${lines} lines`);
    }
    return faults;
  });
}

/** Names each window width at which a proposal card reaches past the window, its contents,
 * text included, reach past the card or the proposal's own column, or a card wide enough for two
 * columns shows its controls anywhere but beside the proposal. */
async function cardsPastTheEdge(page: Page, path: string): Promise<string[]> {
  const found: string[] = [];
  for (const width of WIDTHS) {
    await page.setViewportSize({ width, height: WINDOW_HEIGHT });
    const past = await page.evaluate(
      ({ rounding, twoColumns }) => {
        const edge = document.documentElement.clientWidth;
        const names = new Set<string>();
        if (document.documentElement.scrollWidth > edge) names.add("page");
        const name = (element: Element) =>
          [element.tagName.toLowerCase(), ...element.classList].join(".");
        for (const card of document.querySelectorAll(".review-proposal")) {
          const right = Math.min(edge, card.getBoundingClientRect().right);
          const copy = card.querySelector(".review-proposal-copy");
          const controls = card.querySelector(".review-controls");
          const limitFor = (element: Element) =>
            copy?.contains(element)
              ? Math.min(right, copy.getBoundingClientRect().right)
              : right;
          const boxes = [...card.querySelectorAll("*")].map(
            (element) =>
              [
                name(element),
                element.getBoundingClientRect(),
                element,
              ] as const,
          );
          const text = document.createTreeWalker(card, NodeFilter.SHOW_TEXT);
          while (text.nextNode()) {
            const range = document.createRange();
            range.selectNodeContents(text.currentNode);
            const parent = text.currentNode.parentElement ?? card;
            boxes.push([
              `${name(parent)} text`,
              range.getBoundingClientRect(),
              parent,
            ]);
          }
          for (const [label, box, element] of boxes) {
            if (box.right > limitFor(element) + rounding) names.add(label);
          }
          if (twoColumns && copy && controls) {
            const proposal = copy.getBoundingClientRect();
            const beside = controls.getBoundingClientRect();
            if (
              beside.left < proposal.right - rounding ||
              Math.abs(beside.top - proposal.top) > rounding
            ) {
              names.add("controls not beside the proposal");
            }
          }
        }
        return [...names];
      },
      { rounding: ROUNDING_PX, twoColumns: width >= TWO_COLUMNS_FROM_PX },
    );
    if (past.length > 0) found.push(`${path} at ${width}: ${past.join(", ")}`);
  }
  return found;
}
