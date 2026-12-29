import { expect, test, type Page } from "@playwright/test";
import { z } from "zod";

import {
  acceptedSession,
  day,
  hold,
  inspector,
  items,
  lastDay,
  onlyItem,
  openAgenda,
  openCard,
  publicSchedule,
  publishButton,
  publishStored,
  publishedRevision,
  publishedTitles,
  requestsOf,
  runSql,
  secondOrganizer,
  storedAgenda,
  title,
  titles,
  twoEvents,
  undoButton,
} from "./agenda-support";
import { mutate } from "./support";

const capturedMailSchema = z.object({
  calendars: z.array(z.object({ subject: z.string(), calendar: z.string() })),
});

// Intent: the agenda QA repairs - only the latest accepted valid edit is published, and
// older impossible items are named with a way to repair them.

test("publishes the newest valid edit, or nothing", async ({ page }) => {
  const [slug] = await twoEvents(page);
  await openAgenda(page, slug);
  await openCard(page, "Cliff opening");

  const before = await storedAgenda(page, slug);
  const expectRefused = async (reason: RegExp) => {
    await publishButton(page).click();
    await expect(page.getByText(reason)).toBeVisible();
    expect(await storedAgenda(page, slug)).toEqual(before);
  };

  await title(page).fill("");
  await expect(inspector(page).getByText("Enter a title.")).toBeVisible();
  await expectRefused(/Enter a title. Nothing was published/);
  await title(page).fill("Cliff opening");
  await inspector(page).getByLabel("Ends").fill(`${day}T08:00`);
  await expectRefused(/End must be after start. Nothing was published/);
  await inspector(page).getByLabel("Ends").fill(`${day}T10:00`);
  await inspector(page).getByLabel("Scope").selectOption("room");
  await expectRefused(/Choose a room. Nothing was published/);

  await inspector(page).getByLabel(/^Room/).selectOption({ label: "Hall" });
  await title(page).fill("Cliff welcome");
  await publishButton(page).click();
  await expect.poll(() => publishedRevision(page, slug)).toBe(2);
  expect(await publishedTitles(page, slug)).toEqual(["Cliff welcome"]);
  expect(await titles(page, slug)).toEqual(["Cliff welcome"]);
  const schedule = await publicSchedule(page, slug);
  const hall = schedule.rooms.find((room) => room.name === "Hall");
  expect(schedule.items[0]?.roomId).toBe(hall?.id);
  expect(await calendarFeed(page, slug)).toContain("SUMMARY:Cliff welcome");

  // A save that fails keeps the published agenda as it was.
  await page.route("**/api/trpc/agendas.updateService**", (route) =>
    route.abort("failed"),
  );
  await title(page).fill("Never saved");
  await publishButton(page).click();
  await expect(page.getByText(/nothing was published/i)).toBeVisible();
  expect(await publishedRevision(page, slug)).toBe(2);
});

test("keeps every public output unchanged until the newest edit is accepted", async ({
  page,
}) => {
  // Every reading of the outputs starts the database tool, which takes about a second.
  test.slow();
  const [slug, bay] = await twoEvents(page);
  const speaker = await secondOrganizer(page, slug);
  const session = await acceptedSession(page, speaker, slug, "Cliff talk");
  await publishStored(page, slug);
  const publicPage = speaker.page;
  await publicPage.goto(`/events/${slug}/schedule?view=list&start=${day}`);
  const outputs = async () => {
    await publicPage.reload();
    await expect(publicPage.locator(".fc-list")).toBeVisible();
    return {
      web: await publicPage.locator("main").innerText(),
      json: await publicSchedule(page, slug),
      calendar: await calendarFeed(page, slug),
      notifications: await notifications(page, slug),
      updates: await speakerUpdates(page, speaker.email),
    };
  };
  const before = await outputs();
  const bayBefore = await storedAgenda(page, bay);
  expect(before.json.revision).toBe(2);
  expect(before.notifications).toEqual([delivered("publish", 0)]);

  expect(before.updates).toEqual([update("Invitation", 0, "080000", "090000")]);

  // A clock the test moves itself shows that Publish comes before the 300 ms autosave.
  await page.clock.install();
  await openAgenda(page, slug);
  await openCard(page, "Cliff talk");
  const sent = { saves: 0, publications: 0 };
  page.on("request", (request) => {
    if (requestsOf("agendas.move").test(request.url())) sent.saves += 1;
    if (requestsOf("agendas.publish").test(request.url())) {
      sent.publications += 1;
    }
  });
  const retime = async (start: string, end: string) => {
    await inspector(page).getByLabel("Ends").fill(`${day}T${end}`);
    await inspector(page).getByLabel("Starts").fill(`${day}T${start}`);
  };
  const working = async () => (await storedAgenda(page, slug)).working;
  const storedStart = async () =>
    (await items(page, slug)).find(({ id }) => id === session.id)
      ?.startsAtLocal;

  // Publish is clicked at once, while the edit waits for its autosave.
  const request = await hold(page, "agendas.move");
  const workingBefore = await working();
  await page.clock.pauseAt(new Date(Date.now() + 5_000));
  await retime("15:00", "16:00");
  expect(sent).toEqual({ saves: 0, publications: 0 });
  await publishButton(page).click();
  await page.clock.runFor(100);
  await expect.poll(() => sent).toEqual({ saves: 1, publications: 0 });
  await page.clock.resume();
  expect(await outputs()).toEqual(before);
  expect(await working()).toEqual(workingBefore);
  expect(sent).toEqual({ saves: 1, publications: 0 });
  request.now();
  await expect.poll(() => publishedRevision(page, slug)).toBe(3);
  const rapid = await outputs();
  // Bucharest is three hours ahead of UTC until the last night of the event.
  expectTalkAt(rapid, "2028-10-28T12:00:00.000Z", "3:00pm");
  expect(rapid.notifications).toEqual([
    delivered("publish", 0),
    delivered("update", 1),
  ]);
  expect(rapid.updates).toEqual([
    ...before.updates,
    update("Updated", 1, "120000", "130000"),
  ]);
  expect(await storedStart()).toBe(`${day}T15:00`);

  // The edit saved itself during a pause, and its answer has not arrived yet.
  const answer = await hold(page, "agendas.move", "answer");
  await retime("17:00", "18:00");
  await answer.started;
  expect(await storedStart()).toBe(`${day}T17:00`);
  expect(await outputs()).toEqual(rapid);
  await publishButton(page).click();
  expect(await outputs()).toEqual(rapid);
  expect(sent).toEqual({ saves: 2, publications: 1 });
  answer.now();
  await expect.poll(() => publishedRevision(page, slug)).toBe(4);
  const paused = await outputs();
  expectTalkAt(paused, "2028-10-28T14:00:00.000Z", "5:00pm");
  expect(paused.notifications).toEqual([
    ...rapid.notifications,
    delivered("update", 2),
  ]);
  expect(paused.updates).toEqual([
    ...rapid.updates,
    update("Updated", 2, "140000", "150000"),
  ]);

  const workingPaused = await working();
  await page.route(requestsOf("agendas.move"), (route) =>
    route.abort("failed"),
  );
  await retime("19:00", "20:00");
  await publishButton(page).click();
  await expect(page.getByText(/nothing was published/i)).toBeVisible();
  expect(await outputs()).toEqual(paused);
  expect(await working()).toEqual(workingPaused);
  expect(sent.publications).toBe(2);
  expect(await storedAgenda(page, bay)).toEqual(bayBefore);
});

test("refuses impossible times and links older impossible items for repair", async ({
  page,
}) => {
  const [slug] = await twoEvents(page);
  await openAgenda(page, slug);
  await openCard(page, "Cliff opening");
  await inspector(page).getByLabel("Ends").fill("2028-11-05T10:00");
  await expect(
    inspector(page).getByText(/within the event dates/),
  ).toBeVisible();
  await expect(inspector(page).getByLabel("Ends")).toHaveAccessibleDescription(
    /within the event dates/,
  );
  await expect(
    inspector(page).getByLabel("Starts"),
  ).toHaveAccessibleDescription("");
  // Publishing sends every edit that may be saved, so its refusal shows this one was held.
  await publishButton(page).click();
  await expect(page.getByText(/Nothing was published/)).toBeVisible();
  expect((await onlyItem(page, slug)).endsAtLocal).toBe(`${day}T10:00`);
  await inspector(page)
    .getByRole("button", { name: "Discard changes" })
    .click();
  await expect(inspector(page).getByLabel("Ends")).toHaveValue(`${day}T10:00`);

  // Older versions could save this, which hides the item from the calendar.
  const { id } = await onlyItem(page, slug);
  await runSql(
    `UPDATE agenda_items SET starts_at_local = '2028-11-05T09:00', ends_at_local = '2028-11-05T10:00' WHERE id = '${id}'`,
  );
  await page.goto(`/events/${slug}/agenda`);
  const repairs = page.getByRole("region", { name: "Fix before publishing" });
  await expect(repairs).toContainText("Cliff opening");
  await expect(repairs).toContainText("within the event dates");
  await expect(publishButton(page)).toBeDisabled();
  await repairs.getByRole("button", { name: "Open Cliff opening" }).click();
  await expect(
    inspector(page).getByRole("button", { name: "Close" }),
  ).toBeFocused();
  await inspector(page).getByLabel("Starts").fill(`${lastDay}T09:00`);
  await inspector(page).getByLabel("Ends").fill(`${lastDay}T10:00`);
  await expect(repairs).toHaveCount(0);
  await publishButton(page).click();
  await expect.poll(() => publishedRevision(page, slug)).toBe(2);
});

test("repairs an older canceled session at every time boundary", async ({
  page,
}) => {
  const [slug] = await twoEvents(page);
  const speaker = await secondOrganizer(page, slug);
  const { id, revision } = await acceptedSession(
    page,
    speaker,
    slug,
    "Cliff talk",
  );
  await openAgenda(page, slug);
  await openCard(page, "Cliff talk");
  await mutate(speaker.page.request, "agendas.cancel", {
    slug,
    agendaItemId: id,
    expectedRevision: revision,
  });
  await inspector(page)
    .getByRole("button", { name: "Cancel placement" })
    .click();
  await expect(
    inspector(page).getByRole("button", { name: "Restore placement" }),
  ).toBeVisible();
  // The other organizer canceled it first, so an Undo here would reverse their change.
  await expect(page.getByText("Saving…")).toHaveCount(0);
  await expect(undoButton(page)).toHaveCount(0);

  const repairs = page.getByRole("region", { name: "Fix before publishing" });
  for (const { start, end, problem } of [
    { start: `${lastDay}T23:00`, end: "2028-10-30T00:00", problem: "dates" },
    {
      start: `${lastDay}T03:30`,
      end: `${lastDay}T05:00`,
      problem: "repeats this hour",
    },
  ]) {
    // Older versions could save this; no page can any more.
    await runSql(
      `UPDATE agenda_items SET starts_at_local = '${start}', ends_at_local = '${end}' WHERE id = '${String(id)}'`,
    );
    await openAgenda(page, slug);
    await expect(repairs).toContainText("Cliff talk");
    await expect(repairs).toContainText(problem);
    await expect(publishButton(page)).toBeDisabled();
    await repairs.getByRole("button", { name: "Open Cliff talk" }).click();
    await inspector(page).getByLabel("Starts").fill(`${lastDay}T09:00`);
    await inspector(page).getByLabel("Ends").fill(`${lastDay}T10:00`);
    await expect(repairs).toHaveCount(0);
    await expect(publishButton(page)).toBeEnabled();
  }
  await publishButton(page).click();
  await expect.poll(() => publishedRevision(page, slug)).toBe(2);
});

test("repairs an older item at a time the spring clock change skips", async ({
  page,
}) => {
  await twoEvents(page);
  const slug = `spring-${crypto.randomUUID().slice(0, 8)}`;
  // Bucharest skips 03:00 to 04:00 on this night.
  const night = "2028-03-26";
  await mutate(page.request, "events.create", {
    name: "Spring conference",
    slug,
    startsOn: night,
    endsOn: night,
    timezone: "Europe/Bucharest",
  });
  await mutate(page.request, "agendas.placeService", {
    slug,
    title: "Spring opening",
    scope: { type: "event" },
    startsAtLocal: `${night}T09:00`,
    endsAtLocal: `${night}T10:00`,
  });
  await publishStored(page, slug);
  const { id } = await onlyItem(page, slug);
  await runSql(
    `UPDATE agenda_items SET starts_at_local = '${night}T03:30' WHERE id = '${id}'`,
  );
  await openAgenda(page, slug);
  const repairs = page.getByRole("region", { name: "Fix before publishing" });
  await expect(repairs).toContainText("Spring opening");
  await expect(repairs).toContainText("skip");
  await expect(publishButton(page)).toBeDisabled();
  await repairs.getByRole("button", { name: "Open Spring opening" }).click();
  await inspector(page).getByLabel("Starts").fill(`${night}T08:00`);
  await expect(repairs).toHaveCount(0);
  await publishButton(page).click();
  await expect.poll(() => publishedRevision(page, slug)).toBe(2);
});

async function calendarFeed(page: Page, slug: string) {
  // Calendar apps read this feed directly; no page shows it.
  const response = await page.request.get(
    `/api/v1/events/${slug}/schedule.ics`,
  );
  // Each reading carries the time it was made.
  return (await response.text()).replace(/DTSTAMP:.*/g, "");
}

type Outputs = {
  web: string;
  json: Awaited<ReturnType<typeof publicSchedule>>;
  calendar: string;
};

function expectTalkAt(outputs: Outputs, instant: string, shown: string) {
  const talk = outputs.json.items.find((item) => item.title === "Cliff talk");
  expect(talk?.startsAt).toBe(instant);
  expect(outputs.calendar).toContain(
    `DTSTART:${instant.replace(/[-:]|\.000/g, "")}`,
  );
  expect(outputs.web).toContain(shown);
  expect(outputs.web.toLowerCase()).toContain(
    `revision ${outputs.json.revision}`,
  );
}

function update(
  kind: "Invitation" | "Updated",
  sequence: number,
  start: string,
  end: string,
) {
  return {
    subject: `${kind}: Cliff talk at Cliff conference`,
    sequence: String(sequence),
    start: `20281028T${start}Z`,
    end: `20281028T${end}Z`,
  };
}

/** The calendar entries in the captured mail of one speaker. */
async function speakerUpdates(page: Page, to: string) {
  // The app has no page that shows captured mail.
  const response = await page.request.get(
    `/api/dev/captured-calendar-mail?to=${encodeURIComponent(to)}`,
  );
  const { calendars } = capturedMailSchema.parse(await response.json());
  return calendars.map(({ subject, calendar }) => {
    const read = (name: string) =>
      new RegExp(`^${name}:(.*)\\r$`, "m").exec(calendar)?.[1];
    return {
      subject,
      sequence: read("SEQUENCE"),
      start: read("DTSTART"),
      end: read("DTEND"),
    };
  });
}

function delivered(action: "publish" | "update", sequence: number) {
  return { action, sequence, status: "completed", result: "delivered" };
}

/**
 * Runs the scheduled delivery, whose mail this environment captures, then reads the event's
 * calendar updates. One run takes the oldest few, so other events' updates can come first.
 */
async function notifications(page: Page, slug: string) {
  let updates: Array<Record<string, unknown>> = [];
  await expect
    .poll(async () => {
      // Only the clock starts this delivery, so no page has an action for it.
      const run = await page.request.get("/cdn-cgi/handler/scheduled");
      expect(run.ok()).toBe(true);
      updates = await runSql(
        `SELECT work.action, work.calendar_sequence AS sequence, work.status, attempt.result FROM agenda_delivery_work work LEFT JOIN agenda_delivery_attempts attempt ON attempt.work_id = work.id JOIN agenda_items item ON item.id = work.agenda_item_id JOIN events event ON event.id = item.event_id WHERE event.slug = '${slug}' ORDER BY work.calendar_sequence`,
      );
      return updates.filter(({ status }) => status === "pending");
    })
    .toEqual([]);
  return updates;
}
