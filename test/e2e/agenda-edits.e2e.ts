import { expect, test } from "@playwright/test";

import {
  acceptedSession,
  addServiceBlock,
  changeElsewhere,
  day,
  dragCard,
  hold,
  inspector,
  items,
  loseAnswer,
  moveElsewhere,
  onlyItem,
  openAgenda,
  openCard,
  placeSession,
  publicSchedule,
  publishButton,
  publishedRevision,
  publishedTitles,
  reloadAfter,
  retryButton,
  secondOrganizer,
  storedAgenda,
  switchEvent,
  title,
  titles,
  twoEvents,
  undoButton,
} from "./agenda-support";
import { mutate, query } from "./support";

// Intent: the agenda QA repairs - Undo, drafts and retries stay with the displayed
// event and never replace an edit nobody has seen.

test("keeps Undo with the event it was made in", async ({ page }) => {
  const [cliff, bay] = await twoEvents(page);
  await openAgenda(page, cliff);
  const cliffPublished = await publicSchedule(page, cliff);
  const bayBefore = await storedAgenda(page, bay);
  /** Cliff's working agenda holds these titles. Its public agenda and all of Bay are as before. */
  const expectOnly = async (cliffTitles: string[]) => {
    await expect.poll(() => titles(page, cliff)).toEqual(cliffTitles);
    expect(await publicSchedule(page, cliff)).toEqual(cliffPublished);
    expect(await storedAgenda(page, bay)).toEqual(bayBefore);
  };
  const deleteBlock = async (name: string) => {
    await openCard(page, name);
    await inspector(page)
      .getByRole("button", { name: "Delete service block" })
      .click();
  };
  const both = ["Cliff opening", "New service block"];

  await addServiceBlock(page);
  await expectOnly(both);
  await undoButton(page).click();
  await expectOnly(["Cliff opening"]);
  await expect(undoButton(page)).toHaveCount(0);

  await addServiceBlock(page);
  await expect(undoButton(page)).toBeVisible();
  await expectOnly(both);
  await switchEvent(page, bay);
  await expect(undoButton(page)).toHaveCount(0);
  await expectOnly(both);
  await switchEvent(page, cliff);
  await expect(undoButton(page)).toHaveCount(0);
  await expectOnly(both);

  await deleteBlock("New service block");
  await expect(page.getByText("Service block deleted")).toBeVisible();
  await expectOnly(["Cliff opening"]);
  await undoButton(page).click();
  await expectOnly(both);
  await expect(undoButton(page)).toHaveCount(0);

  await deleteBlock("New service block");
  await expect(undoButton(page)).toBeVisible();
  await expectOnly(["Cliff opening"]);
  await switchEvent(page, bay);
  await expect(undoButton(page)).toHaveCount(0);
  await expectOnly(["Cliff opening"]);
  await switchEvent(page, cliff);
  await expect(undoButton(page)).toHaveCount(0);
  await expectOnly(["Cliff opening"]);

  // The answer to this delete arrives after the person has moved to the other event.
  const release = await hold(page, "agendas.removeService");
  await deleteBlock("Cliff opening");
  await release.started;
  await switchEvent(page, bay);
  await expectOnly(["Cliff opening"]);
  release.now();
  await expectOnly([]);
  await expect(undoButton(page)).toHaveCount(0);
  await expect(page).toHaveURL(new RegExp(`/events/${bay}/agenda$`));
  await switchEvent(page, cliff);
  await expect(undoButton(page)).toHaveCount(0);
  await expectOnly([]);
});

test("leaves filters, team and task drafts behind on an event switch", async ({
  page,
}) => {
  const [cliff, bay] = await twoEvents(page);
  const teamsAndTasks = () =>
    Promise.all(
      [cliff, bay].flatMap((slug) => [
        query(page.request, "eventTeam.list", { slug }),
        query(page.request, "onboarding.organizerBoard", { slug }),
      ]),
    );
  const before = await teamsAndTasks();
  await openAgenda(page, cliff);
  await page.getByLabel("Search unplaced items").fill("cliff talk");
  await switchEvent(page, bay);
  await expect(page.getByLabel("Search unplaced items")).toHaveValue("");

  await page.goto(`/events/${cliff}/team`);
  await page.getByLabel("Email address").fill("only-for-cliff@example.com");
  await page.getByLabel("Event role").selectOption("reviewer");
  await switchEvent(page, bay);
  await expect(page.getByLabel("Email address")).toHaveValue("");
  await expect(page.getByLabel("Event role")).toHaveValue("organizer");

  await page.goto(`/events/${cliff}/readiness/task-definitions`);
  const name = page.getByRole("textbox", { name: "Name" });
  await name.fill("Cliff safety form");
  await switchEvent(page, bay, "readiness");
  await page.getByRole("link", { name: "Task definitions" }).click();
  await expect(name).toHaveValue("");
  expect(await teamsAndTasks()).toEqual(before);
});

test("keeps an unfinished agenda edit with its own event", async ({ page }) => {
  const [cliff, bay] = await twoEvents(page);
  await moveElsewhere(page, cliff, "13:00", "14:00");
  const bayBefore = await storedAgenda(page, bay);
  await openAgenda(page, cliff);
  await openCard(page, "Cliff opening");
  await title(page).fill("Cliff welcome");
  await switchEvent(page, bay);

  await expect.poll(() => titles(page, cliff)).toEqual(["Cliff welcome"]);
  expect(await publishedTitles(page, cliff)).toEqual(["Cliff opening"]);

  // The rename waits behind the new block, so its own words are not stored on return.
  await switchEvent(page, cliff);
  const release = await hold(page, "agendas.placeService");
  await page.getByRole("button", { name: /New service block/ }).press("Enter");
  await release.started;
  await openCard(page, "Cliff welcome");
  await title(page).fill("Cliff doors");
  await switchEvent(page, bay);
  await switchEvent(page, cliff);
  await expect(page.getByText("Saving your earlier changes")).toBeVisible();
  await expect(page.locator(".agenda-calendar-card")).toHaveCount(0);
  release.now();
  await openCard(page, "Cliff doors");
  await title(page).fill("Cliff gates");
  await title(page).fill("Cliff doors");
  await publishButton(page).click();
  await expect
    .poll(async () => (await publishedTitles(page, cliff)).sort())
    .toEqual(["Cliff doors", "New service block"]);
  expect(await titles(page, cliff)).toEqual([
    "Cliff doors",
    "New service block",
  ]);
  expect(await storedAgenda(page, bay)).toEqual(bayBefore);
});

test("keeps focus and every character while a title saves", async ({
  page,
}) => {
  const [slug] = await twoEvents(page);
  await openAgenda(page, slug);
  await openCard(page, "Cliff opening");
  await title(page).fill("");
  const release = await hold(page, "agendas.updateService");
  await title(page).pressSequentially("Doors ");
  await release.started;
  await page.keyboard.type("open");
  release.now();
  await expect.poll(() => titles(page, slug)).toEqual(["Doors open"]);
  await page.keyboard.type(" early");

  await expect(title(page)).toBeFocused();
  await expect(title(page)).toHaveValue("Doors open early");
  await expect.poll(() => titles(page, slug)).toEqual(["Doors open early"]);
});

test("retries the current draft and asks before replacing someone else's change", async ({
  page,
}) => {
  const [slug] = await twoEvents(page);
  const other = await secondOrganizer(page, slug);
  await openAgenda(page, slug);
  await openCard(page, "Cliff opening");
  await page.route("**/api/trpc/agendas.updateService**", (route) =>
    route.abort("failed"),
  );
  await title(page).fill("First words");
  await expect(retryButton(page)).toBeVisible();
  await title(page).fill("Second words");
  await page.unroute("**/api/trpc/agendas.updateService**");
  await retryButton(page).click();
  await expect.poll(() => titles(page, slug)).toEqual(["Second words"]);
  await expect(retryButton(page)).toHaveCount(0);

  await page.route("**/api/trpc/agendas.updateService**", (route) =>
    route.abort("failed"),
  );
  await title(page).fill("My words");
  await expect(retryButton(page)).toBeVisible();
  await changeElsewhere(other.page, slug, {
    title: "Their words",
    start: "08:00",
  });
  await page.unroute("**/api/trpc/agendas.updateService**");
  await retryButton(page).click();
  await expect(
    inspector(page).getByText("Saved now: Their words"),
  ).toBeVisible();
  await expect(inspector(page).getByText("Yours: My words")).toBeVisible();
  expect(await titles(page, slug)).toEqual(["Their words"]);

  // The page reads the agenda again after saving; the next change must come after that read.
  const reloaded = reloadAfter(page, "agendas.updateService");
  await inspector(page)
    .getByRole("button", { name: "Save my changes" })
    .click();
  await reloaded;
  await expect.poll(() => titles(page, slug)).toEqual(["My words"]);
  // The time was theirs alone, so it stays.
  expect((await onlyItem(page, slug)).startsAtLocal).toBe(`${day}T08:00`);

  await changeElsewhere(other.page, slug, { title: "Their second words" });
  await title(page).fill("My second words");
  await inspector(page)
    .getByRole("button", { name: "Use the saved version" })
    .click();
  await expect(title(page)).toHaveValue("Their second words");
  expect(await titles(page, slug)).toEqual(["Their second words"]);
});

test("refuses a move and an Undo made from an old version", async ({
  page,
}) => {
  const [slug] = await twoEvents(page);
  const other = await secondOrganizer(page, slug);
  await openAgenda(page, slug);
  await moveElsewhere(other.page, slug, "13:00", "14:00");
  await dragCard(page, "Cliff opening", 100);
  await expect(
    page.getByText(/“Cliff opening”: This agenda item changed since/),
  ).toBeVisible();
  expect((await onlyItem(page, slug)).startsAtLocal).toBe(`${day}T13:00`);
  await publishButton(page).click();
  await expect(
    page.getByText(/Retry or discard it first. Nothing was published/),
  ).toBeVisible();
  expect(await publishedRevision(page, slug)).toBe(1);
  await page.getByRole("button", { name: "Discard change" }).click();

  await openCard(page, "Cliff opening");
  await expect(inspector(page).getByLabel("Starts")).toHaveValue(
    `${day}T13:00`,
  );
  await dragCard(page, "Cliff opening", 100);
  await expect(page.getByText("Move saved")).toBeVisible();
  await moveElsewhere(other.page, slug, "16:00", "17:00");
  await undoButton(page).click();
  await expect(
    page.getByText(/“Cliff opening”: This agenda item changed since/),
  ).toBeVisible();
  expect((await onlyItem(page, slug)).startsAtLocal).toBe(`${day}T16:00`);
  expect(await publishedTitles(page, slug)).toEqual(["Cliff opening"]);
});

test("stores one of two moves made at once and refuses stale actions", async ({
  page,
}) => {
  const [slug] = await twoEvents(page);
  const other = await secondOrganizer(page, slug);
  const { id } = await acceptedSession(page, other, slug, "Cliff talk");
  const pages = [page, other.page];
  for (const each of pages) {
    await openAgenda(each, slug);
    await openCard(each, "Cliff talk");
  }
  const holds = await Promise.all(
    pages.map((each) => hold(each, "agendas.move")),
  );
  const answers = pages.map((each) =>
    each.waitForResponse((response) => response.url().includes("agendas.move")),
  );
  for (const [index, each] of pages.entries()) {
    await inspector(each)
      .getByLabel("Ends")
      .fill(`${day}T1${index + 5}:00`);
  }
  await Promise.all(holds.map(({ started }) => started));
  for (const { now } of holds) now();
  const statuses = (await Promise.all(answers)).map((answer) =>
    answer.status(),
  );
  expect([...statuses].sort()).toEqual([200, 409]);
  const won = statuses.indexOf(200);
  const session = async () =>
    (await items(page, slug)).find((item) => item.id === id);
  const stored = await session();
  expect(stored?.endsAtLocal).toBe(`${day}T1${won + 5}:00`);

  // The page has not seen the other organizer's move when it acts.
  for (const action of ["Cancel placement", "Return to unplaced"]) {
    await openAgenda(page, slug);
    await openCard(page, "Cliff talk");
    const current = await session();
    await mutate(other.page.request, "agendas.move", {
      slug,
      agendaItemId: id,
      expectedRevision: current?.revision,
      roomId: current?.roomId,
      startsAtLocal: `${day}T12:00`,
      endsAtLocal: `${day}T18:00`,
    });
    const theirs = await session();
    await inspector(page).getByRole("button", { name: action }).click();
    await expect(
      page.getByText(/“Cliff talk”: This agenda item changed since/),
    ).toBeVisible();
    expect(await session()).toEqual(theirs);
  }
});

test("does not put back a session that someone else returned to unplaced again", async ({
  page,
}) => {
  const [slug] = await twoEvents(page);
  const other = await secondOrganizer(page, slug);
  const session = await acceptedSession(page, other, slug, "Cliff talk");
  await openAgenda(page, slug);
  await openCard(page, "Cliff talk");
  await inspector(page)
    .getByRole("button", { name: "Return to unplaced" })
    .click();
  await expect(undoButton(page)).toBeVisible();
  const placed = await placeSession(other.page, slug);
  expect(placed.id).toBe(session.id);
  await mutate(other.page.request, "agendas.unplaceProgram", {
    slug,
    agendaItemId: placed.id,
    expectedRevision: placed.revision,
  });

  await undoButton(page).click();
  await expect(
    page.getByText(/“Cliff talk”: This agenda item changed since/),
  ).toBeVisible();
  expect(await titles(page, slug)).toEqual(["Cliff opening"]);
});

test("adds a block once when its first answer was lost", async ({ page }) => {
  const [slug] = await twoEvents(page);
  // A new block starts at 09:00, so nothing but the lost answer can stop publication.
  await moveElsewhere(page, slug, "13:00", "14:00");
  await openAgenda(page, slug);
  const published = await publicSchedule(page, slug);
  await loseAnswer(page, "agendas.placeService");
  await page.getByRole("button", { name: /New service block/ }).press("Enter");
  const both = ["Cliff opening", "New service block"];
  await expect.poll(() => titles(page, slug)).toEqual(both);
  await publishButton(page).click();
  await expect(
    page.getByText(/Retry or discard it first. Nothing was published/),
  ).toBeVisible();
  expect(await publicSchedule(page, slug)).toEqual(published);

  await page.getByRole("button", { name: "Retry" }).click();
  await expect(page.getByRole("button", { name: "Retry" })).toHaveCount(0);
  await expect(
    page.locator(".agenda-calendar-card", { hasText: "New service block" }),
  ).toHaveCount(1);
  expect(await titles(page, slug)).toEqual(both);
  await expect(publishButton(page)).toBeEnabled();
  expect(await publicSchedule(page, slug)).toEqual(published);

  await publishButton(page).click();
  await expect.poll(() => publishedRevision(page, slug)).toBe(2);
  expect((await publishedTitles(page, slug)).sort()).toEqual(both);
});

test("does not add a block again after someone deleted it", async ({
  page,
}) => {
  const [slug] = await twoEvents(page);
  await openAgenda(page, slug);
  await loseAnswer(page, "agendas.placeService");
  await page.getByRole("button", { name: /New service block/ }).press("Enter");
  await expect.poll(() => titles(page, slug)).toHaveLength(2);
  const added = (await items(page, slug)).find(
    ({ serviceTitle }) => serviceTitle === "New service block",
  );
  await mutate(page.request, "agendas.removeService", {
    slug,
    agendaItemId: added?.id,
    expectedRevision: added?.revision,
  });

  await page.getByRole("button", { name: "Retry" }).click();
  await expect(
    page.getByText(
      /“New service block”: This block was added and then deleted/,
    ),
  ).toBeVisible();
  expect(await titles(page, slug)).toEqual(["Cliff opening"]);
  await page.getByRole("button", { name: "Discard change" }).click();
  await expect(
    page.locator(".agenda-calendar-card", { hasText: "New service block" }),
  ).toHaveCount(0);
  await expect(publishButton(page)).toBeEnabled();
});

test("keeps a canceled session canceled when Undo puts it back", async ({
  page,
}) => {
  const [slug] = await twoEvents(page);
  const other = await secondOrganizer(page, slug);
  await acceptedSession(page, other, slug, "Cliff talk");
  await openAgenda(page, slug);
  await openCard(page, "Cliff talk");
  await inspector(page)
    .getByRole("button", { name: "Cancel placement" })
    .click();
  await expect(page.getByText("Placement canceled")).toBeVisible();
  await inspector(page)
    .getByRole("button", { name: "Return to unplaced" })
    .click();
  await expect(page.getByText("returned to unplaced")).toBeVisible();

  await undoButton(page).click();
  await expect(
    inspector(page).getByRole("button", { name: "Restore placement" }),
  ).toBeVisible();
  await publishButton(page).click();
  await expect.poll(() => publishedRevision(page, slug)).toBe(2);
  expect(await publishedTitles(page, slug)).toEqual(["Cliff opening"]);
});
