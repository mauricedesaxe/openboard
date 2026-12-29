import { expect, test, type Browser, type Page } from "@playwright/test";

import { signIn } from "./support";

// Intent: Safari refused to create an event in Asia/Kolkata and a stored older
// name was shown as UTC. Each device zone below arrives as that browser spells it.
for (const zone of [
  { device: "Asia/Kolkata", older: "Asia/Calcutta", search: "calcutta" },
  { device: "Europe/Kyiv", older: "Europe/Kiev", search: "kiev" },
]) {
  test(`creates and edits an event from a ${zone.device} device`, async ({
    browser,
  }) => {
    const page = await openAs(browser, "zone-owner", zone.device);
    const slug = uniqueSlug("browser-zone");
    await page.goto("/events/new");
    await expect(page.getByLabel("Timezone")).toHaveValue(zone.device);
    await page.getByLabel("Event name").fill("Browser zone event");
    await page.getByLabel("Slug").fill(slug);
    await page.getByLabel("Starts").fill("2035-01-10");
    await page.getByLabel("Ends").fill("2035-01-12");
    await page.getByRole("button", { name: "Create event" }).click();
    await expect(page).toHaveURL(new RegExp(`/events/${slug}$`));

    // The form offers only current names, so the older one is stored directly.
    const renamed = await page.request.post("/api/trpc/events.updateSettings", {
      data: {
        slug,
        name: "Browser zone event",
        startsOn: "2035-01-10",
        endsOn: "2035-01-12",
        timezone: zone.older,
        expectedRevision: 1,
      },
    });
    expect(renamed.ok()).toBe(true);

    await page.goto(`/events/${slug}/settings`);
    const field = page.getByLabel("Timezone");
    await expect(field).toHaveValue(zone.older);
    await page
      .getByRole("textbox", { name: "Event name" })
      .fill("Edited zone event");
    await save(page);
    await page.reload();
    await expect(field).toHaveValue(zone.older);

    // Typed by hand, because fill would clear the old name even if a click did not.
    await field.click();
    await page.keyboard.type(zone.search);
    await expect(field).toHaveValue(zone.search);
    await page.getByRole("option", { name: zone.device }).click();
    await expect(field).toHaveValue(zone.device);
    await save(page);
    await page.reload();
    await expect(field).toHaveValue(zone.device);
  });
}

// Intent: unrecognized text must be refused, never saved as another zone.
test("refuses timezone text that matches no zone", async ({ browser }) => {
  const page = await openAs(browser, "zone-text", "UTC");
  const slug = uniqueSlug("browser-zone-text");
  await createEvent(page, slug, "America/Los_Angeles");
  await page.goto(`/events/${slug}/settings`);
  await page.getByLabel("Timezone").fill("Atlantis");
  await expect(page.getByText("No timezone matches “Atlantis”")).toBeVisible();
  await page.getByRole("button", { name: "Save event settings" }).click();
  await expect(page.getByRole("alert")).toContainText(
    "Choose a timezone from the list.",
  );
  await page.reload();
  await expect(page.getByLabel("Timezone")).toHaveValue("America/Los_Angeles");
});

// Intent: an event could be moved before its call's deadline, with no way to
// change both together.
test("moves an event and its proposal deadline together", async ({
  browser,
}) => {
  const page = await openAs(browser, "deadline-repair", "Asia/Kolkata");
  const slug = uniqueSlug("browser-deadline-repair");
  await createEvent(page, slug, "America/Los_Angeles");
  // Setup only. One minute before the last day ends in Los Angeles.
  const draft = await page.request.post("/api/trpc/cfps.createDraft", {
    data: {
      slug,
      name: "Browser call",
      deadline: "2035-01-13T07:59:00.000Z",
      formats: ["Talk"],
      customFields: [],
    },
  });
  expect(draft.ok()).toBe(true);

  await page.goto(`/events/${slug}/settings`);
  await page.getByLabel("Ends").fill("2035-01-11");
  const deadline = page.getByLabel("Proposal deadline · Browser call");
  await expect(deadline).toHaveValue("2035-01-12T23:59");
  await page.getByRole("button", { name: "Save event settings" }).click();
  await expect(page.getByRole("alert")).toContainText("Browser call");

  // Intent: a corrected deadline must not look like one that is still wrong.
  const warning = page.getByText("Choose a future deadline on or before");
  await deadline.fill("2035-01-12T00:00");
  await expect(warning).toBeVisible();
  await deadline.fill("2035-01-11T23:59");
  await expect(warning).toBeHidden();
  await expect(page.getByRole("alert")).toBeHidden();
  await save(page);
  await page.goto(`/events/${slug}/cfp/manage`);
  await expect(page.getByLabel("Deadline")).toHaveValue("2035-01-11T23:59");
});

// Intent: an event named "New" took the address of the Create event page.
test("asks for another address when the event is called New", async ({
  browser,
}) => {
  const page = await openAs(browser, "reserved", "UTC");
  await page.goto("/events/new");
  await page.getByLabel("Event name").fill("New");
  await expect(page.getByLabel("Slug")).toHaveValue("new");
  await page.getByLabel("Starts").fill("2035-01-10");
  await page.getByLabel("Ends").fill("2035-01-12");
  await page.getByRole("button", { name: "Create event" }).click();
  await expect(page.getByRole("alert")).toContainText("“new” is reserved");
  await expect(page).toHaveURL(/\/events\/new$/);
});

function uniqueSlug(prefix: string): string {
  return `${prefix}-${Date.now()}`;
}

async function openAs(
  browser: Browser,
  person: string,
  timezoneId: string,
): Promise<Page> {
  const context = await browser.newContext({ timezoneId });
  const page = await context.newPage();
  await page.goto("/");
  await signIn(
    page,
    `browser-${person}-${Date.now()}@example.com`,
    "Open my board",
  );
  return page;
}

async function createEvent(page: Page, slug: string, timezone: string) {
  // Setup only: creating through the form is covered above.
  const response = await page.request.post("/api/trpc/events.create", {
    data: {
      name: "Browser setup event",
      slug,
      startsOn: "2035-01-10",
      endsOn: "2035-01-12",
      timezone,
    },
  });
  expect(response.ok()).toBe(true);
}

async function save(page: Page) {
  await page.getByRole("button", { name: "Save event settings" }).click();
  await expect(page.getByText("Event settings saved")).toBeVisible();
}
