import { expect, test } from "@playwright/test";

import {
  codeSentTo,
  codesSentTo,
  expectNothingOf,
  expectReceipt,
  noticeSession,
  nothing,
  openProposalCall,
  type ProposalCall,
} from "./proposal-ownership-support";
import { completeSignIn, mutate, signIn } from "./support";

// Intent for every journey here: the approved QA problems C01 (a visit submitted someone else's
// abandoned proposal), H04 (two tabs became one receipt) and M08 (the code went to the speaker).
test.setTimeout(90_000);

let call: ProposalCall;
let ada: string;
let bea: string;
let grace: string;

test.beforeEach(async ({ browser, context }) => {
  call = await openProposalCall(browser, context);
  ({ ada, bea, grace } = call);
});

test("another person's session on the waiting code page submits nothing", async ({
  context,
  page,
}) => {
  await call.fillProposal(page, { title: "Ada's ferry timetable" });
  await page.getByRole("button", { name: "Sign in and submit" }).click();
  await expect(codeSentTo(page, ada)).toBeVisible();

  const otherTab = await context.newPage();
  await otherTab.goto("/sign-in");
  await signIn(otherTab, bea, "Open my board");
  await noticeSession(page);

  await expect(page).toHaveURL(new RegExp(`/events/${call.slug}/cfp$`));
  await expect(page.getByLabel("Title")).toHaveValue("");
  await expectNothingOf(page, ["Ada", ada]);
  expect(call.recorded()).toEqual(nothing);
});

test("a verified return submits once, and an edited one waits for review", async ({
  page,
}) => {
  await call.fillProposal(page, { title: "Ada's ferry timetable" });
  await page.getByRole("button", { name: "Sign in and submit" }).click();
  await expect(codeSentTo(page, ada)).toBeVisible();

  await page.goBack();
  await page
    .getByRole("textbox", { name: "Workshop requirements" })
    .fill("A projector as well.");
  await page.goForward();
  await completeSignIn(page, "Return to proposal");
  await expect(
    page.getByText("You changed this proposal after asking for the code"),
  ).toBeVisible();
  await expect(
    page.getByRole("textbox", { name: "Workshop requirements" }),
  ).toHaveValue("A projector as well.");
  expect(call.recorded()).toEqual(nothing);

  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expectReceipt(page, "Ada's ferry timetable");
  const once = {
    submissions: 1,
    speakers: 1,
    invitations: 0,
    files: 1,
    owners: [ada],
  };
  expect(call.recorded()).toEqual(once);

  await call.visitCfp(page);
  await expect(page.getByLabel("Title")).toHaveValue("");
  expect(call.recorded()).toEqual(once);
});

// The reply to a correct code can be lost after the server has signed the person in.
test("a verified return whose reply was lost still submits once", async ({
  page,
}) => {
  await call.fillProposal(page, { title: "Ada's ferry timetable" });
  await page.getByRole("button", { name: "Sign in and submit" }).click();
  await page.route("**/api/auth/sign-in/email-otp", async (route) => {
    await route.fetch();
    await route.abort("connectionreset");
  });
  await completeSignIn(page, "Verify and submit proposal");
  await expectReceipt(page, "Ada's ferry timetable");
  expect(call.recorded()).toMatchObject({ submissions: 1, owners: [ada] });
});

// The person agreed to submit answers to the form they saw, not to a later one.
test("a verified return to a changed form submits nothing until it is checked", async ({
  browser,
  page,
}) => {
  await call.fillProposal(page, { title: "Ada's ferry timetable" });
  await page.getByRole("button", { name: "Sign in and submit" }).click();
  await expect(codeSentTo(page, ada)).toBeVisible();

  const organizer = await browser.newContext();
  const organizerPage = await organizer.newPage();
  await organizerPage.goto("/sign-in");
  await signIn(organizerPage, call.organizerEmail, "Open my board");
  await mutate(organizer.request, "cfps.updateDraft", {
    slug: call.slug,
    cfpId: call.cfp.id,
    expectedDeadline: call.cfp.deadline,
    expectedRevision: call.cfp.revision,
    name: call.cfp.name,
    deadline: call.cfp.deadline,
    formats: ["Workshop", "Keynote"],
    customFields: call.cfp.customFields,
  });
  await organizer.close();

  await page.reload();
  await completeSignIn(page, "Verify and submit proposal");
  await expect(
    page.getByText("Your proposal has not been sent."),
  ).toBeVisible();
  await expect(page.getByLabel("Title")).toHaveValue("Ada's ferry timetable");
  await expect(page.getByLabel("Format")).toHaveValue("");
  expect(call.recorded()).toEqual(nothing);

  await page.getByLabel("Format").selectOption("Keynote");
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expectReceipt(page, "Ada's ferry timetable");
  expect(call.recorded()).toMatchObject({
    submissions: 1,
    files: 1,
    owners: [ada],
  });
});

test("submitting for someone else sends the code to the submitter", async ({
  page,
}) => {
  await call.fillProposal(page, {
    title: "Grace on harbour cranes",
    speaker: { name: "Grace Okoro", email: grace },
    submitter: ada,
  });
  await page.getByRole("button", { name: "Sign in and submit" }).click();
  await expect(codeSentTo(page, ada)).toBeVisible();
  expect(codesSentTo(ada)).toBeGreaterThan(0);
  expect(codesSentTo(grace)).toBe(0);
  expect(call.recorded()).toEqual(nothing);

  await completeSignIn(page, "Verify and submit proposal");
  await expectReceipt(page, "Grace on harbour cranes");
  expect(call.recorded()).toEqual({
    submissions: 1,
    speakers: 1,
    invitations: 1,
    files: 1,
    owners: [ada],
  });
  expect(codesSentTo(grace)).toBe(0);
});
