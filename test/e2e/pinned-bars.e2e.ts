import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import { cfpSchema } from "../../src/shared/cfps";

import { mutate, reviewVersions, signIn, signedInUserId } from "./support";

const idSchema = z.object({ id: z.string() });

// Both sides of every width and height at which the stylesheet moves a bar or the report button,
// between the narrowest supported window and a wide desktop.
// At 480 tall the refused alert leaves the narrowest windows no room for both, so a height limit
// set too low fails there.
const WIDTHS = [320, 480, 481, 600, 601, 800, 801, 1120, 1121, 1280, 1920];
const HEIGHTS = [320, 480, 540, 541, 900];

// Intent: the owner's report of "Report a problem" covering "Publish decisions" on the refused
// decisions page, which asks that the two never overlap in any window and both stay reachable.
test("keeps the report button clear of the bars pinned to the window's edge", async ({
  page,
}) => {
  const suffix = `${Date.now()}-${crypto.randomUUID().slice(0, 8)}`;
  const slug = `browser-pinned-bars-${suffix}`;
  const email = `browser-pinned-bars-${suffix}@example.com`;
  await page.goto("/");
  await signIn(page, email, "Open my board");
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
  const room = await mutate(
    page.request,
    "rooms.create",
    { slug, name: "Main hall" },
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
  const proposal = (title: string) => ({
    title,
    abstract: `${title}, told by the people who do it.`,
    format: "Talk",
    trackId: track.id,
    customAnswers: {},
  });
  const draftOwnerUserId = await signedInUserId(page.request);
  const submit = (title: string) =>
    mutate(
      page.request,
      "submissions.submit",
      {
        ...proposal(title),
        slug,
        cfpId: cfp.id,
        clientDraftId: crypto.randomUUID(),
        draftOwnerUserId,
        proposedSpeakers: [{ name: "Robin Speaker", email }],
      },
      idSchema,
    );
  const walking = await submit("Walking the city");
  const cycling = await submit("Cycling to work");
  await mutate(page.request, "reviews.openRound", { slug });
  await mutate(page.request, "reviews.closeRound", {
    slug,
    allowMissingReviews: true,
  });
  for (const { id } of [walking, cycling]) {
    await mutate(page.request, "decisions.queue", {
      slug,
      submissionId: id,
      status: "accept_queued",
      ...(await reviewVersions(page.request, slug, id)),
    });
  }

  await page.goto(`/events/${slug}/review/decisions`);
  const include = page.getByLabel("Include in this publication");
  const publish = page.getByRole("button", { name: "Publish decisions" });
  await expect(include).toHaveCount(2);
  await include.first().check();
  await include.last().check();
  await mutate(page.request, "submissions.updateOwn", {
    ...proposal("Motorcycle stunt demo"),
    submissionId: walking.id,
    expectedRevision: 1,
  });
  await publish.click();
  await expect(page.getByRole("alert")).toContainText("nothing was published");
  expect(await overlappingLayouts(page, ".publication-bar")).toEqual([]);
  await page.getByRole("button", { name: "Keep queued acceptance" }).click();
  await expect(include).toHaveCount(2);
  await include.first().check();
  await include.last().check();
  await expect(
    page.getByText("Publish 2 selected outcomes together"),
  ).toBeVisible();

  const report = page.getByRole("button", { name: "Report a problem" });
  for (const height of HEIGHTS) {
    await page.setViewportSize({ width: 390, height });
    await publish.click({ trial: true });
    await report.click();
    await page.getByRole("button", { name: "Close" }).click();
  }
  await publish.click();
  await expect(publish).toHaveCount(0);

  const placement = await mutate(
    page.request,
    "agendas.placeService",
    {
      slug,
      title: "Lunch",
      scope: { type: "room", roomId: room.id },
      startsAtLocal: "2028-08-10T12:00",
      endsAtLocal: "2028-08-10T13:00",
    },
    idSchema,
  );
  await page.goto(`/events/${slug}/agenda?item=${placement.id}`);
  await page.getByRole("button", { name: "Delete service block" }).click();
  const undo = page.getByRole("button", { name: "Undo" });
  await expect(undo).toBeVisible();
  expect(await overlappingLayouts(page, ".agenda-undo")).toEqual([]);
  await undo.click();
  await expect(undo).toHaveCount(0);
  await expect(page.locator(".agenda-calendar-card")).toContainText("Lunch");
});

/** Names each window size and scroll position whose painted boxes, shadows included, meet. */
async function overlappingLayouts(page: Page, bar: string): Promise<string[]> {
  const overlapping: string[] = [];
  for (const width of WIDTHS) {
    for (const height of HEIGHTS) {
      await page.setViewportSize({ width, height });
      overlapping.push(
        ...(await page.evaluate((selector) => {
          const painted = (target: string) => {
            const element = document.querySelector(target);
            if (!element) throw new Error(`Expected ${target} on the page`);
            const { left, top, right, bottom } =
              element.getBoundingClientRect();
            const [, x = "0", y = "0"] =
              /(\d+)px (\d+)px/.exec(getComputedStyle(element).boxShadow) ?? [];
            return {
              left,
              top,
              right: right + Number(x),
              bottom: bottom + Number(y),
            };
          };
          return ["top", "middle", "end"].flatMap((position, index) => {
            const range = document.documentElement.scrollHeight - innerHeight;
            window.scrollTo(0, (range * index) / 2);
            const pinned = painted(selector);
            const report = painted(".problem-report-trigger");
            const meet =
              pinned.left < report.right &&
              report.left < pinned.right &&
              pinned.top < report.bottom &&
              report.top < pinned.bottom;
            return meet
              ? [`${innerWidth}x${innerHeight} at the ${position}`]
              : [];
          });
        }, bar)),
      );
    }
  }
  return overlapping;
}
