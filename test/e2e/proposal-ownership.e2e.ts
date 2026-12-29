import { readFileSync } from "node:fs";

import { expect, test } from "@playwright/test";

import {
  allowFileSaves,
  clearSavedFiles,
  codeSentTo,
  expectNothingOf,
  expectReceipt,
  loseNextSubmitResponse,
  nothing,
  openProposalCall,
  readLocal,
  refuseFileSaves,
  replaceSession,
  saveEarlierDraft,
  signOut,
  type ProposalCall,
} from "./proposal-ownership-support";
import { signIn, signedInUserId } from "./support";

// Intent for every journey here: the approved QA problems C01 (a visit submitted someone else's
// abandoned proposal), H04 (two tabs became one receipt) and M08 (the code went to the speaker).
test.setTimeout(90_000);

const outline = "test/fixtures/outline.pdf";

let call: ProposalCall;
let ada: string;
let bea: string;
let grace: string;

test.beforeEach(async ({ browser, context }) => {
  call = await openProposalCall(browser, context);
  ({ ada, bea, grace } = call);
});

test("an abandoned verification submits nothing for the next visitor", async ({
  page,
}) => {
  await call.fillProposal(page, { title: "Ada's ferry timetable" });
  await page.getByRole("button", { name: "Sign in and submit" }).click();
  await expect(codeSentTo(page, ada)).toBeVisible();

  await page.goBack();
  await expect(page.getByLabel("Audience")).toHaveValue("Experienced");
  await page
    .getByRole("textbox", { name: "Workshop requirements" })
    .fill("Ada's edit after Back.");

  await page.goto("/sign-in");
  await signIn(page, bea, "Open my board");
  await call.visitCfp(page);
  await expect(page.getByLabel("Title")).toHaveValue("");
  await expect(
    page.getByText("This browser holds a draft that may be someone else’s"),
  ).toBeVisible();
  await expectNothingOf(page, ["Ada", ada]);
  expect(call.recorded()).toEqual(nothing);

  await signOut(page);
  await call.visitCfp(page);
  await expect(page.getByLabel("Title")).toHaveValue("");
  await expectNothingOf(page, ["Ada", ada]);
  expect(call.recorded()).toEqual(nothing);
});

test("a signed-out proposal outlives its tab, hidden until its own person signs in", async ({
  context,
  page,
}) => {
  await call.fillProposal(page, { title: "Ada's ferry timetable" });
  const later = await context.newPage();
  await page.close();

  await call.visitCfp(later);
  const hidden = later.getByText(
    "This browser holds a draft that may be someone else’s",
  );
  await expect(hidden).toBeVisible();
  await expect(later.getByLabel("Title")).toHaveValue("");
  await expectNothingOf(later, ["Ada", ada]);

  await later.goto("/sign-in");
  await signIn(later, bea, "Open my board");
  await call.visitCfp(later);
  await expect(hidden).toBeVisible();
  await expect(later.getByRole("button", { name: "Open it" })).toBeHidden();
  await expectNothingOf(later, ["Ada", ada]);
  await signOut(later);

  await call.visitCfp(later);
  await call.signInFromNotice(later, ada);
  await expect(later.getByLabel("Title")).toHaveValue("");
  await later.getByRole("button", { name: "Open it" }).click();
  await expect(
    later.getByRole("textbox", { name: "Workshop requirements" }),
  ).toHaveValue("A whiteboard and sticky notes.");
  await expect(later.getByText("outline.pdf")).toBeVisible();
  expect(call.recorded()).toEqual(nothing);

  await later.getByRole("button", { name: "Submit proposal" }).click();
  await expectReceipt(later, "Ada's ferry timetable");
  await expect(later.getByText("outline.pdf")).toBeVisible();
  expect(call.recorded()).toMatchObject({ submissions: 1, owners: [ada] });
});

test("a closed draft for someone else belongs to its submitter, not the speaker", async ({
  context,
  page,
}) => {
  await call.fillProposal(page, {
    title: "Grace on harbour cranes",
    speaker: { name: "Grace Okoro", email: grace },
    submitter: ada,
  });
  const later = await context.newPage();
  await page.close();

  await call.visitCfp(later);
  await call.signInFromNotice(later, grace);
  await expect(
    later.getByText("This browser holds a draft that may be someone else’s"),
  ).toBeVisible();
  await expect(later.getByRole("button", { name: "Open it" })).toBeHidden();
  await expectNothingOf(later, ["Grace on harbour cranes", ada]);
  await signOut(later);

  await call.visitCfp(later);
  await call.signInFromNotice(later, ada);
  await later.getByRole("button", { name: "Open it" }).click();
  await expect(
    later.getByRole("textbox", { name: "Workshop requirements" }),
  ).toHaveValue("A whiteboard and sticky notes.");
  expect(call.recorded()).toEqual(nothing);
});

test("a draft with no address opens in its own tab after sign-in, on a click", async ({
  page,
}) => {
  await call.visitCfp(page);
  await page.getByLabel("Title").fill("Tide tables");
  await page.goto("/sign-in");
  await signIn(page, ada, "Open my board");
  await call.visitCfp(page);
  await expect(page.getByLabel("Title")).toHaveValue("");
  await expect(
    page.getByText("A draft with no email address was started in this tab."),
  ).toBeVisible();
  await expectNothingOf(page, ["Tide tables"]);
  await page.getByRole("button", { name: "Open it" }).click();
  await expect(page.getByLabel("Title")).toHaveValue("Tide tables");
  expect(call.recorded()).toEqual(nothing);
});

test("two edited tabs keep both versions and get separate receipts", async ({
  context,
  page,
}) => {
  await page.goto("/sign-in");
  await signIn(page, ada, "Open my board");
  await call.fillProposal(page, { title: "Ferry timetable" });
  const second = await context.newPage();
  await call.visitCfp(second);
  await expect(second.getByText("outline.pdf")).toBeVisible();
  await second.getByRole("button", { name: "Back", exact: true }).click();
  await second.getByRole("button", { name: "Back", exact: true }).click();

  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByRole("button", { name: "Back", exact: true }).click();
  await page.getByLabel("Title").fill("Ferry timetable, first tab");
  await second.getByLabel("Title").fill("Ferry timetable, second tab");
  await expect(
    second.getByText("This draft was changed or submitted in another tab."),
  ).toBeVisible();

  await page.reload();
  await expect(page.getByLabel("Title")).toHaveValue(
    "Ferry timetable, first tab",
  );
  await second.reload();
  await expect(second.getByLabel("Title")).toHaveValue(
    "Ferry timetable, second tab",
  );

  for (const tab of [page, second]) {
    await tab.getByRole("button", { name: "Continue" }).click();
    await tab.getByRole("button", { name: "Continue" }).click();
    await expect(tab.getByText("outline.pdf")).toBeVisible();
    await tab.getByRole("button", { name: "Submit proposal" }).click();
  }
  await expectReceipt(page, "Ferry timetable, first tab");
  await expectReceipt(second, "Ferry timetable, second tab");
  await expect(page.getByText("outline.pdf")).toBeVisible();
  await expect(second.getByText("outline.pdf")).toBeVisible();
  expect(page.url()).not.toBe(second.url());
  expect(call.recorded()).toEqual({
    submissions: 2,
    speakers: 2,
    invitations: 0,
    files: 2,
    owners: [ada, ada],
  });
});

test("a lost response reuses its receipt only for the same proposal", async ({
  page,
}) => {
  await page.goto("/sign-in");
  await signIn(page, ada, "Open my board");
  await call.fillProposal(page, { title: "Ferry timetable" });
  await loseNextSubmitResponse(page);
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  const once = {
    submissions: 1,
    speakers: 1,
    invitations: 0,
    files: 1,
    owners: [ada],
  };
  expect(call.recorded()).toEqual(once);

  await page
    .getByRole("textbox", { name: "Workshop requirements" })
    .fill("Changed before the retry.");
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expect(
    page.getByText(
      "A different version of this proposal was already submitted",
    ),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Workshop requirements" }),
  ).toHaveValue("Changed before the retry.");
  expect(call.recorded()).toEqual(once);

  await page
    .getByRole("textbox", { name: "Workshop requirements" })
    .fill("A whiteboard and sticky notes.");
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expectReceipt(page, "Ferry timetable");
  const firstReceipt = page.url();
  expect(call.recorded()).toEqual(once);

  await call.fillProposal(page, { title: "Tide tables" });
  await loseNextSubmitResponse(page);
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await page
    .getByRole("textbox", { name: "Workshop requirements" })
    .fill("A second version on purpose.");
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await page
    .getByRole("button", { name: "Submit this as a separate proposal" })
    .click();
  await expectReceipt(page, "Tide tables");
  await expect(
    page.getByRole("textbox", { name: "Workshop requirements" }),
  ).toHaveValue("A second version on purpose.");
  expect(page.url()).not.toBe(firstReceipt);
  expect(call.recorded()).toMatchObject({ submissions: 3, files: 3 });
});

test("a separate proposal asks for an uploaded file this browser no longer holds", async ({
  page,
}) => {
  await page.goto("/sign-in");
  await signIn(page, ada, "Open my board");
  await call.fillProposal(page, { title: "Tide tables" });
  await loseNextSubmitResponse(page);
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expect(page.getByRole("alert")).toBeVisible();
  await clearSavedFiles(page);
  await page.reload();
  await expect(page.getByText("Attached: outline.pdf")).toBeVisible();
  await page
    .getByRole("textbox", { name: "Workshop requirements" })
    .fill("A second version on purpose.");
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await page
    .getByRole("button", { name: "Submit this as a separate proposal" })
    .click();

  await expect(
    page.getByText("“outline.pdf” is no longer saved in this browser"),
  ).toBeVisible();
  await expect(page.getByText("Attached: outline.pdf")).toBeHidden();
  await expect(
    page.getByRole("button", { name: "Submit proposal" }),
  ).toBeEnabled();
  expect(call.recorded()).toMatchObject({ submissions: 1, files: 1 });

  await page.getByLabel("Session outline").setInputFiles(outline);
  await expect(page.getByText("Attached: outline.pdf")).toBeVisible();
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expectReceipt(page, "Tide tables");
  await expect(page.getByText("outline.pdf")).toBeVisible();
  expect(call.recorded()).toMatchObject({ submissions: 2, files: 2 });
});

// Two tabs share one stored file for each question of a draft.
test("saving a file again keeps the file another tab attached since", async ({
  context,
  page,
}) => {
  await page.goto("/sign-in");
  await signIn(page, ada, "Open my board");
  await refuseFileSaves(page);
  await call.fillProposal(page, { title: "Tide tables" });
  const unsaved = page
    .getByRole("alert")
    .filter({ hasText: "This browser could not save “outline.pdf”." });
  await expect(unsaved).toBeVisible();

  const secondTab = await context.newPage();
  await call.visitCfp(secondTab);
  await expect(
    secondTab.getByText("“outline.pdf” is no longer saved in this browser"),
  ).toBeVisible();
  await secondTab.getByLabel("Session outline").setInputFiles({
    name: "newer.pdf",
    mimeType: "application/pdf",
    buffer: readFileSync(outline),
  });
  await expect(secondTab.getByText("Attached: newer.pdf")).toBeVisible();

  await allowFileSaves(page);
  await unsaved.getByRole("button", { name: "Try saving again" }).click();
  await expect(
    page.getByText("This draft was changed or submitted in another tab."),
  ).toBeVisible();
  await expect(unsaved).toBeHidden();
  await page.reload();
  await expect(page.getByText("Attached: outline.pdf")).toBeVisible();
  await secondTab.reload();
  await expect(secondTab.getByText("Attached: newer.pdf")).toBeVisible();
  expect(call.recorded()).toEqual(nothing);
});

test("a draft from an earlier version opens only for its own person", async ({
  page,
}) => {
  await page.goto("/sign-in");
  const earlierKey = `openboard:proposal-draft:${call.slug}`;
  const earlier = await saveEarlierDraft(page, earlierKey, {
    slug: call.slug,
    title: "Ada's saved talk",
    email: ada,
  });

  await signIn(page, bea, "Open my board");
  await call.visitCfp(page);
  await expect(page.getByLabel("Title")).toHaveValue("");
  await expect(
    page.getByText("This browser holds a draft that may be someone else’s"),
  ).toBeVisible();
  await expectNothingOf(page, ["Ada", ada]);
  expect(await readLocal(page, earlierKey)).toBe(earlier);
  expect(call.recorded()).toEqual(nothing);
  await signOut(page);

  await signIn(page, ada, "Open my board");
  await call.visitCfp(page);
  await expect(page.getByLabel("Title")).toHaveValue("");
  expect(await readLocal(page, earlierKey)).toBe(earlier);
  await page.getByRole("button", { name: "Open it" }).click();
  await expect(page.getByLabel("Audience")).toHaveValue("Experienced");
  await expect(page.getByText("saved-outline.pdf")).toBeVisible();
  expect(call.recorded()).toEqual(nothing);

  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expectReceipt(page, "Ada's saved talk");
  await expect(page.getByText("saved-outline.pdf")).toBeVisible();
  expect(call.recorded()).toMatchObject({ submissions: 1, owners: [ada] });
});

test("an old tab cannot submit under the account that replaced its own", async ({
  browser,
  context,
  page,
}) => {
  await page.goto("/sign-in");
  await signIn(page, ada, "Open my board");
  await call.fillProposal(page, { title: "Ada's ferry timetable" });

  const elsewhere = await browser.newContext();
  const beaPage = await elsewhere.newPage();
  await beaPage.goto("/sign-in");
  await signIn(beaPage, bea, "Open my board");
  const beaId = await signedInUserId(beaPage.request);
  await replaceSession(context, elsewhere);
  expect(await signedInUserId(page.request)).toBe(beaId);

  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expect(
    page.getByText(`You are now signed in as ${bea}. Nothing was submitted`),
  ).toBeVisible();
  await expect(page.getByLabel("Title")).toHaveValue("");
  await expectNothingOf(page, ["Ada", ada]);
  expect(call.recorded()).toEqual(nothing);

  await signOut(page);
  await signIn(page, ada, "Open my board");
  await call.visitCfp(page);
  await expect(page.getByText("outline.pdf")).toBeVisible();
  await elsewhere.close();
});
