import { expect, test, type Page } from "@playwright/test";

import {
  createEvent,
  mutate,
  requestSignInCode,
  signedInUserId,
} from "./support";

test("refreshes the public CFP after its definition changes", async ({
  page,
}) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-cfp-inputs-${suffix}`;
  await page.goto("/");
  await signIn(page, `browser-cfp-owner-${suffix}@example.com`);
  await createEvent(page, slug);
  await page.goto(`/events/${slug}/tracks`);
  await page
    .getByRole("textbox", { name: "New track name" })
    .fill("Web systems");
  await page.getByRole("button", { name: "Add" }).first().click();
  await expect(page.getByText("Track created", { exact: true })).toBeVisible();
  await page.goto(`/events/${slug}/rooms`);
  await page.getByRole("textbox", { name: "New room name" }).fill("Studio");
  await page.getByRole("button", { name: "Add" }).click();
  await expect(page.getByText("Room created", { exact: true })).toBeVisible();
  await page.goto(`/events/${slug}/cfp/manage`);
  await expect(
    page.getByText("Draft configuration", { exact: true }),
  ).toBeVisible();
  const cfpNavigation = page
    .getByRole("navigation", {
      name: "Browser CFP Input Conference navigation",
    })
    .getByRole("link", { name: "CFP" });
  await expect(
    cfpNavigation.getByLabel("1 item needs attention"),
  ).toBeVisible();

  const formats = page.getByRole("textbox", { name: "Formats" });
  await formats.fill("");
  await formats.pressSequentially("Talk, Lightning talk");
  await expect(formats).toHaveValue("Talk, Lightning talk");

  await page.getByRole("button", { name: "+ Single select" }).click();
  const options = page.getByRole("textbox", { name: "Options" });
  await options.fill("");
  await options.pressSequentially("First, Second choice");
  await expect(options).toHaveValue("First, Second choice");
  await page.getByRole("button", { name: "+ File" }).click();
  // The builder offers exactly the types the upload path stores, so an
  // organizer cannot ask for one that every applicant would be refused.
  const fileTypes = page.getByRole("group", { name: "Accepted file types" });
  await expect(fileTypes.getByRole("checkbox")).toHaveCount(5);
  await expect(fileTypes.getByRole("checkbox", { name: "PDF" })).toBeChecked();
  await fileTypes.getByRole("checkbox", { name: "PNG" }).check();
  await expect(page.getByLabel("Maximum MB")).toHaveValue("10");

  await page.getByRole("textbox", { name: "CFP name" }).fill("Browser CFP");
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByText("Draft created", { exact: true })).toBeVisible();
  await expect(
    page.getByText("Draft configuration", { exact: true }),
  ).toBeVisible();
  await expect(
    cfpNavigation.getByLabel("1 item needs attention"),
  ).toBeVisible();
  await expect(page.getByRole("button", { name: "Save form" })).toBeVisible();
  await expect(page.getByRole("textbox", { name: "Formats" })).toHaveValue(
    "Talk, Lightning talk",
  );
  await expect(page.getByRole("textbox", { name: "Options" })).toHaveValue(
    "First, Second choice",
  );

  await expect(
    page.getByRole("button", { name: "Publish CFP and open submissions" }),
  ).toBeVisible();
  await page
    .getByRole("button", { name: "Publish CFP and open submissions" })
    .click();
  await expect(cfpNavigation.getByLabel(/needs attention/)).toHaveCount(0);
  await expect(
    page.getByText("Public proposal form", { exact: true }),
  ).toBeVisible();
  await page.getByRole("link", { name: "View public form →" }).click();
  await expect(
    page.getByRole("heading", { name: "Browser CFP", exact: true }),
  ).toBeVisible();
  await page.goBack();
  await expect(page.locator("#cfp-name-new")).toHaveValue("");
  const openCfp = page.locator(".cfp-builder").filter({
    has: page.locator(".status-open"),
  });
  await openCfp
    .getByRole("textbox", { name: "CFP name" })
    .fill("Updated Browser CFP");
  await openCfp.getByRole("button", { name: "Save form" }).click();
  await expect(page.getByText("CFP saved", { exact: true })).toBeVisible();
  await openCfp.getByRole("link", { name: "View public form →" }).click();
  await expect(
    page.getByRole("heading", { name: "Updated Browser CFP" }),
  ).toBeVisible();
});

test("shows an open CFP as closed after its deadline", async ({ page }) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-closed-cfp-${suffix}`;
  await page.goto("/");
  await signIn(page, `browser-closed-cfp-owner-${suffix}@example.com`);
  await createEvent(page, slug);
  await mutate(page.request, "tracks.create", {
    slug,
    name: "Web systems",
  });
  const deadline = new Date(Date.now() + 5_000).toISOString();
  const cfp = await mutate(page.request, "cfps.createDraft", {
    slug,
    name: "Closed Browser CFP",
    deadline,
    formats: ["Talk"],
    customFields: [],
  });
  await mutate(page.request, "cfps.open", {
    slug,
    cfpId: cfp.id,
    expectedDeadline: cfp.deadline,
    name: cfp.name,
    deadline: cfp.deadline,
    formats: cfp.formats,
    customFields: cfp.customFields,
  });

  await page.goto(`/events/${slug}/cfp/manage`);

  const openCfp = page.locator(".cfp-builder").filter({
    has: page.getByRole("heading", { name: "Closed Browser CFP" }),
  });
  await expect(openCfp.locator(".status-open")).toBeVisible();
  await expect(openCfp.locator(".status-closed")).toBeVisible({
    timeout: 10_000,
  });
  await expect(
    openCfp.getByText("Closed proposal form", { exact: true }),
  ).toBeVisible();
  await expect(
    openCfp.getByRole("link", { name: "View public form →" }),
  ).toHaveCount(0);

  await page.goto(`/events/${slug}/cfp`);
  await expect(
    page.getByRole("heading", { name: "This CFP is closed" }),
  ).toBeVisible();
  await expect(
    page.getByText("This call for proposals is closed."),
  ).toBeVisible();
});

test("bounds and explains the CFP deadline in event time", async ({ page }) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-cfp-deadline-${suffix}`;
  await page.goto("/");
  await signIn(page, `browser-cfp-deadline-owner-${suffix}@example.com`);
  await createEvent(page, slug);
  await page.goto(`/events/${slug}/cfp/manage`);

  const deadline = page.getByLabel("Deadline");
  await expect(deadline).toHaveValue("2028-08-10T17:00");
  await expect(deadline).toHaveAttribute("min", /^20\d\d-\d\d-\d\dT\d\d:\d\d$/);
  await expect(deadline).toHaveAttribute("max", "2028-08-12T23:59");
  await expect(page.getByText(/Aug 10, 2028.*Aug 12, 2028/)).toBeVisible();

  await deadline.fill("2020-01-01T09:00");
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(
    page.getByText("Choose a deadline in the future."),
  ).toBeVisible();

  await deadline.fill("2028-08-13T00:00");
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(
    page.getByText("Choose a deadline on or before the event end date."),
  ).toBeVisible();

  await deadline.fill("");
  await page.getByRole("button", { name: "Create draft" }).click();
  await expect(page.getByText("Choose a deadline.")).toBeVisible();

  await deadline.fill("2028-07-01T09:00");
  await expect(
    page.getByText("The deadline is before the event starts."),
  ).toBeVisible();
});

test("saves unrelated changes after a stored CFP deadline passes", async ({
  page,
}) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-passed-cfp-deadline-${suffix}`;
  await page.goto("/");
  await signIn(page, `browser-passed-deadline-owner-${suffix}@example.com`);
  await createEvent(page, slug);
  await mutate(page.request, "cfps.createDraft", {
    slug,
    name: "Past deadline CFP",
    deadline: "2028-08-01T09:00:00Z",
    formats: ["Talk"],
    customFields: [],
  });

  await page.clock.install({ time: new Date("2028-08-02T09:00:00Z") });
  await page.goto(`/events/${slug}/cfp/manage`);
  const draft = page.locator(".cfp-builder").filter({
    has: page.locator(".status-draft"),
  });
  await draft
    .getByRole("textbox", { name: "CFP name" })
    .fill("Renamed past deadline CFP");
  await draft.getByRole("button", { name: "Save form" }).click();
  await expect(page.getByText("CFP saved", { exact: true })).toBeVisible();
});

test("keeps both versions of a stale CFP form until one is chosen", async ({
  page,
}) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-stale-cfp-${suffix}`;
  await page.goto("/");
  await signIn(page, `browser-stale-cfp-owner-${suffix}@example.com`);
  await createEvent(page, slug);
  await mutate(page.request, "tracks.create", { slug, name: "Web systems" });
  const initialDeadline = new Date(Date.now() + 8_000);
  const cfp = await mutate(page.request, "cfps.createDraft", {
    slug,
    name: "Initial CFP",
    deadline: initialDeadline.toISOString(),
    formats: ["Talk"],
    customFields: [],
  });
  await mutate(page.request, "cfps.open", {
    slug,
    cfpId: cfp.id,
    expectedDeadline: cfp.deadline,
    name: cfp.name,
    deadline: cfp.deadline,
    formats: cfp.formats,
    customFields: cfp.customFields,
  });

  await page.goto(`/events/${slug}/cfp/manage`);
  const openCfp = page.locator(".cfp-builder").filter({
    has: page.locator(".status-open"),
  });
  await openCfp.getByRole("textbox", { name: "CFP name" }).fill("Stale CFP");
  await openCfp
    .getByLabel("Deadline")
    .fill(
      eventLocalDateTime(new Date(initialDeadline.getTime() + 60 * 60_000)),
    );

  await mutate(page.request, "cfps.updateDraft", {
    slug,
    cfpId: cfp.id,
    expectedDeadline: cfp.deadline,
    name: "Updated elsewhere",
    deadline: new Date(
      initialDeadline.getTime() + 2 * 60 * 60_000,
    ).toISOString(),
    formats: cfp.formats,
    customFields: cfp.customFields,
  });
  await expect(
    openCfp.getByRole("heading", { name: "Updated elsewhere" }),
  ).toBeVisible({
    timeout: 15_000,
  });

  await openCfp.getByRole("button", { name: "Save form" }).click();
  const conflict = openCfp.getByRole("alert").filter({
    hasText: "This CFP changed while you were editing. Nothing was saved.",
  });
  await expect(conflict).toBeVisible();
  const name = conflict.getByRole("group", { name: /^CFP name/ });
  const deadline = conflict.getByRole("group", { name: /^Deadline/ });
  await expect(name).toContainText("Stale CFP");
  await expect(name).toContainText("Updated elsewhere");

  await openCfp.getByRole("button", { name: "Save form" }).click();
  await expect(
    openCfp.getByText("CFP name: choose which version to keep before saving."),
  ).toBeVisible();
  await name.getByRole("radio", { name: /^Keep yours/ }).check();
  await deadline.getByRole("radio", { name: /^Use theirs/ }).check();
  await openCfp.getByRole("button", { name: "Save form" }).click();
  await expect(page.getByText("CFP saved", { exact: true })).toBeVisible();

  await page.reload();
  await expect(openCfp.getByRole("textbox", { name: "CFP name" })).toHaveValue(
    "Stale CFP",
  );
  await expect(openCfp.getByLabel("Deadline")).toHaveValue(
    eventLocalDateTime(new Date(initialDeadline.getTime() + 2 * 60 * 60_000)),
  );
});

test("refreshes the public CFP after its tracks change", async ({ page }) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-cfp-tracks-${suffix}`;
  await page.goto("/");
  await signIn(page, `browser-cfp-track-owner-${suffix}@example.com`);
  await createEvent(page, slug);
  await page.goto(`/events/${slug}/tracks`);
  await page
    .getByRole("textbox", { name: "New track name" })
    .fill("Web systems");
  await page.getByRole("button", { name: "Add" }).first().click();
  // Leaving at once can cancel the request that creates the track.
  await expect(page.getByText("Track created", { exact: true })).toBeVisible();
  await page.goto(`/events/${slug}/cfp/manage`);
  await page.getByRole("textbox", { name: "CFP name" }).fill("Browser CFP");
  await page.getByRole("button", { name: "Create draft" }).click();
  await page
    .getByRole("button", { name: "Publish CFP and open submissions" })
    .click();
  await page.getByRole("link", { name: "View public form →" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByLabel("Track")).toContainText("Web systems");

  await page.goBack();
  await page.goto(`/events/${slug}/tracks`);
  await page
    .getByRole("textbox", { name: "New track name" })
    .fill("AI systems");
  await page.getByRole("button", { name: "Add" }).first().click();
  await expect(page.getByText("Track created", { exact: true })).toBeVisible();
  await page.goto(`/events/${slug}/cfp/manage`);
  await page.getByRole("link", { name: "View public form →" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByLabel("Track")).toContainText("AI systems");
});

test("keeps focused routes direct and removes the combined setup route", async ({
  page,
}) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-focused-routes-${suffix}`;
  const ownerEmail = `browser-focused-owner-${suffix}@example.com`;
  await page.goto("/");
  await signIn(page, ownerEmail);
  await createEvent(page, slug);

  await page.goto(`/events/${slug}/tracks`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Tracks" }),
  ).toBeVisible();
  await page.goto(`/events/${slug}/rooms`);
  await expect(
    page.getByRole("heading", { level: 1, name: "Rooms" }),
  ).toBeVisible();
  await page.goto(`/events/${slug}/cfp/manage`);
  await expect(
    page.getByRole("heading", { name: "Browser CFP Input Conference CFP" }),
  ).toBeVisible();

  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto(`/events/${slug}/tracks`);
  await page.getByRole("button", { name: "Open navigation" }).click();
  const mobileNavigation = page.locator(".app-sidebar.navigation-open");
  await mobileNavigation
    .getByRole("navigation", {
      name: "Browser CFP Input Conference navigation",
    })
    .getByRole("link", { name: "CFP" })
    .click();
  await expect(page).toHaveURL(`/events/${slug}/cfp/manage`);

  await page.goto(`/events/${slug}/cfp/setup`);
  await expect(page).toHaveURL(`/events/${slug}/cfp/setup`);
  await expect(page.locator(".workspace-main")).toBeEmpty();
});

test("locks track structure after the first submission", async ({ page }) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-locked-tracks-${suffix}`;
  const ownerEmail = `browser-locked-owner-${suffix}@example.com`;
  await page.goto("/");
  await signIn(page, ownerEmail);
  await createEvent(page, slug);
  const track = await mutate(page.request, "tracks.create", {
    slug,
    name: "Web systems",
  });
  const cfp = await mutate(page.request, "cfps.createDraft", {
    slug,
    name: "Locked CFP",
    deadline: "2028-08-01T00:00:00Z",
    formats: ["Talk"],
    customFields: [],
  });
  await mutate(page.request, "cfps.open", {
    slug,
    cfpId: cfp.id,
    expectedDeadline: cfp.deadline,
    name: cfp.name,
    deadline: cfp.deadline,
    formats: cfp.formats,
    customFields: cfp.customFields,
  });
  await mutate(page.request, "submissions.submit", {
    slug,
    cfpId: cfp.id,
    clientDraftId: crypto.randomUUID(),
    draftOwnerUserId: await signedInUserId(page.request),
    title: "A locked structure",
    abstract: "This proposal locks the event track structure for organizers.",
    format: "Talk",
    trackId: track.id,
    proposedSpeakers: [{ name: "Owner Speaker", email: ownerEmail }],
    customAnswers: {},
  });

  await page.goto(`/events/${slug}/tracks`);
  await expect(
    page.getByRole("textbox", { name: "New track name" }),
  ).toBeDisabled();
  await expect(
    page.getByRole("textbox", { name: "track name: Web systems" }),
  ).toBeDisabled();
  await expect(page.getByRole("button", { name: "Save" })).toBeDisabled();
  await expect(page.getByRole("button", { name: "Archive" })).toBeDisabled();
});

async function signIn(page: Page, email: string) {
  const code = await requestSignInCode(page, email);
  await page.getByRole("textbox", { name: "Sign-in code" }).fill(code);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.startsWith("/sign-in")),
    page.getByRole("button", { name: "Open my board" }).click(),
  ]);
}

function eventLocalDateTime(date: Date): string {
  const values = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", {
      day: "2-digit",
      hour: "2-digit",
      hourCycle: "h23",
      minute: "2-digit",
      month: "2-digit",
      timeZone: "Europe/Berlin",
      year: "numeric",
    })
      .formatToParts(date)
      .map((part) => [part.type, part.value]),
  );
  return `${values.year}-${values.month}-${values.day}T${values.hour}:${values.minute}`;
}
