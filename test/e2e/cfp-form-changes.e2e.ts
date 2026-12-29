import { expect, test } from "@playwright/test";

import { cfpSchema } from "../../src/shared/cfps";

import { createEvent, createOpenCfp, mutate, signIn } from "./support";

test("keeps the answers when the form changes before the proposal is sent", async ({
  page,
}) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-changed-form-${suffix}`;
  const ownerEmail = `browser-changed-form-${suffix}@example.com`;
  await page.goto("/");
  await signIn(page, ownerEmail, "Open my board");
  const cfp = await createOpenCfp(page, slug);

  await page.goto(`/events/${slug}/cfp`);
  await page.getByRole("textbox", { name: "Title" }).fill("A patient proposal");
  await page
    .getByRole("textbox", { name: "Abstract" })
    .fill("This proposal was written while the organizer changed the form.");
  await page.getByLabel("Format").selectOption("Talk");
  await page.getByLabel("Track").selectOption({ label: "Web systems" });
  await page.getByRole("button", { name: "Continue" }).click();
  await page
    .getByRole("textbox", { name: "Proposed speaker name" })
    .fill("Patient Speaker");
  await page
    .getByRole("textbox", { name: "Proposed speaker email" })
    .fill(ownerEmail);
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Audience").selectOption("Beginner");

  await mutate(page.request, "cfps.updateDraft", {
    slug,
    cfpId: cfp.id,
    expectedDeadline: cfp.deadline,
    expectedRevision: cfp.revision,
    name: cfp.name,
    deadline: cfp.deadline,
    formats: ["Workshop", "Keynote"],
    customFields: cfp.customFields,
  });
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expect(
    page.getByRole("alert").filter({
      hasText:
        "This form changed after you started. Your proposal has not been sent.",
    }),
  ).toBeInViewport();
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue(
    "A patient proposal",
  );
  await expect(page.getByLabel("Format")).toHaveValue("");

  await page.getByLabel("Format").selectOption("Keynote");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(
    page.getByRole("textbox", { name: "Proposed speaker name" }),
  ).toHaveValue("Patient Speaker");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByLabel("Audience")).toHaveValue("Beginner");
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expect(
    page.getByRole("heading", { name: "A patient proposal" }),
  ).toBeVisible();
  await expect(page).toHaveURL(/\/submissions\/[0-9a-f-]+$/);
});

test("names what changed when a saved draft is reopened on a changed form", async ({
  page,
}) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-reopened-draft-${suffix}`;
  await page.goto("/");
  await signIn(
    page,
    `browser-reopened-draft-${suffix}@example.com`,
    "Open my board",
  );
  const cfp = await createOpenCfp(page, slug);
  const [audience, requirements, outline] = cfpSchema.parse(cfp).customFields;

  await page.goto(`/events/${slug}/cfp`);
  await page.getByRole("textbox", { name: "Title" }).fill("A patient proposal");
  await page
    .getByRole("textbox", { name: "Abstract" })
    .fill("This draft was left open overnight while the form changed.");
  await page.getByLabel("Format").selectOption("Talk");
  await page.getByLabel("Track").selectOption({ label: "Web systems" });
  await page.getByRole("button", { name: "Continue" }).click();
  await page
    .getByRole("textbox", { name: "Proposed speaker name" })
    .fill("Patient Speaker");
  await page
    .getByRole("textbox", { name: "Proposed speaker email" })
    .fill("patient-speaker@example.com");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Audience").selectOption("Experienced");
  await page
    .getByRole("textbox", { name: "Workshop requirements" })
    .fill("Two projectors");
  await page.goto("/");

  await mutate(page.request, "cfps.updateDraft", {
    slug,
    cfpId: cfp.id,
    expectedDeadline: cfp.deadline,
    expectedRevision: cfp.revision,
    name: cfp.name,
    deadline: cfp.deadline,
    formats: ["Workshop", "Keynote"],
    customFields: [
      audience,
      { ...requirements, label: "Accessibility needs" },
      outline,
      {
        key: "recording",
        label: "Recording permission",
        type: "short_text",
        required: false,
      },
    ],
  });
  await page.goto(`/events/${slug}/cfp`);

  const notice = page.getByRole("alert");
  await expect(notice.getByRole("listitem")).toHaveText([
    "Choose again: Format (“Talk” is no longer offered)",
    "New question: Recording permission",
    "“Workshop requirements” is now “Accessibility needs”. Check that your answer still fits.",
  ]);
  await expect(page.getByRole("textbox", { name: "Title" })).toHaveValue(
    "A patient proposal",
  );
  await page.reload();
  await expect(notice.getByRole("listitem")).toHaveCount(3);

  await page.getByLabel("Format").selectOption("Keynote");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(
    page.getByRole("textbox", { name: "Accessibility needs" }),
  ).toHaveValue("Two projectors");
});

test("keeps a format saved in one tab when another tab renames the CFP", async ({
  page,
}) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-two-tabs-${suffix}`;
  await page.goto("/");
  await signIn(
    page,
    `browser-two-tabs-owner-${suffix}@example.com`,
    "Open my board",
  );
  await createEvent(page, slug);
  await mutate(page.request, "cfps.createDraft", {
    slug,
    name: "Share your systems story",
    deadline: "2028-07-01T09:00:00Z",
    formats: ["Talk", "Workshop"],
    customFields: [],
  });
  const otherTab = await page.context().newPage();
  await page.goto(`/events/${slug}/cfp/manage`);
  await otherTab.goto(`/events/${slug}/cfp/manage`);
  await otherTab
    .getByRole("textbox", { name: "CFP name" })
    .fill("Tell us how it runs");

  await page
    .getByRole("textbox", { name: "Formats" })
    .fill("Talk, Workshop, Keynote");
  await page.getByRole("button", { name: "Save form" }).click();
  await expect(page.getByText("CFP saved", { exact: true })).toBeVisible();

  await otherTab.getByRole("button", { name: "Save form" }).click();
  await expect(
    otherTab.getByText(
      "This CFP changed while you were editing. Nothing was saved.",
    ),
  ).toBeVisible();
  await expect(otherTab.getByRole("textbox", { name: "CFP name" })).toHaveValue(
    "Tell us how it runs",
  );
  await expect(otherTab.getByRole("textbox", { name: "Formats" })).toHaveValue(
    "Talk, Workshop, Keynote",
  );
  await otherTab.getByRole("button", { name: "Save form" }).click();
  await expect(otherTab.getByText("CFP saved", { exact: true })).toBeVisible();

  await page.reload();
  await expect(page.getByRole("textbox", { name: "CFP name" })).toHaveValue(
    "Tell us how it runs",
  );
  await expect(page.getByRole("textbox", { name: "Formats" })).toHaveValue(
    "Talk, Workshop, Keynote",
  );
});

test("keeps unsaved CFP edits with their own event", async ({ page }) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-first-event-${suffix}`;
  const otherSlug = `browser-other-event-${suffix}`;
  await page.goto("/");
  await signIn(
    page,
    `browser-switch-owner-${suffix}@example.com`,
    "Open my board",
  );
  await createEvent(page, slug);
  await createEvent(page, otherSlug);
  // Opening both first leaves nothing to load that would remount the form.
  await page.goto(`/events/${otherSlug}/cfp/manage`);
  const name = page.getByRole("textbox", { name: "CFP name" });
  await expect(name).toBeVisible();
  const switcher = page.getByRole("combobox", { name: "Switch active event" });
  await switcher.selectOption(slug);
  await expect(page).toHaveURL(`/events/${slug}/cfp/manage`);
  const untouchedName = await name.inputValue();
  await name.fill("Only for the first event");

  await switcher.selectOption(otherSlug);
  await expect(page).toHaveURL(`/events/${otherSlug}/cfp/manage`);
  await expect(name).toHaveValue(untouchedName);
});
