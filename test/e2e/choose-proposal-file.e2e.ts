import { readFileSync, writeFileSync } from "node:fs";

import { expect, test, type Page } from "@playwright/test";

import { createOpenCfp, signIn } from "./support";

test.setTimeout(60_000);

// Issue report C04: a refused replacement was announced, then the earlier file
// was submitted. Issue report M07: a short title only failed two steps later.
test("submits only the file the applicant confirmed", async ({
  page,
}, testInfo) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-chosen-file-${suffix}`;
  await page.goto("/");
  await signIn(page, `browser-owner-${suffix}@example.com`, "Open my board");
  await createOpenCfp(page, slug);
  await page.goto(`/events/${slug}/cfp`);

  const title = page.getByRole("textbox", { name: "Title" });
  await fillIdea(page, "A");
  await page.getByRole("button", { name: "Continue" }).click();
  await expect(page.getByRole("alert")).toHaveText(
    "Title: Enter at least 2 characters.",
  );
  await expect(title).toBeFocused();
  await title.fill("Chosen on purpose");
  await reachOutlineQuestion(page, `browser-speaker-${suffix}@example.com`);

  const outline = page.getByLabel("Session outline");
  const chosen = pdfOfSize(1_000_000);
  writeFileSync(testInfo.outputPath("chosen.pdf"), chosen);
  await outline.setInputFiles(testInfo.outputPath("chosen.pdf"));
  await expect(page.getByText("Attached: chosen.pdf")).toBeVisible();
  writeFileSync(testInfo.outputPath("too-large.pdf"), pdfOfSize(1_000_001));
  await outline.setInputFiles(testInfo.outputPath("too-large.pdf"));
  await expect(page.getByRole("alert")).toContainText(
    "“too-large.pdf” was not attached. It is larger than 1 MB.",
  );
  await page.reload();
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expect(
    page.getByText("Decide what to attach for Session outline"),
  ).toBeVisible();
  await expect(outline).toBeFocused();
  await expect(page).toHaveURL(`/events/${slug}/cfp`);

  await page.getByRole("button", { name: "Keep “chosen.pdf”" }).click();
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expect(page).toHaveURL(/\/submissions\/[0-9a-f-]+$/, {
    timeout: 15_000,
  });
  // The link opens a PDF viewer, which hides the bytes. This request carries
  // the page's own sign-in.
  const response = await page.request.get(
    (await page
      .getByRole("link", { name: "chosen.pdf" })
      .getAttribute("href")) ?? "",
  );
  expect(new Uint8Array(await response.body())).toEqual(chosen);
});

// Issue report H06: a file the browser had not saved was lost at sign-in with
// no warning. Removing a file must also remove the browser's copy.
test("keeps the applicant on the form until the file is saved", async ({
  page,
}) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-unsaved-file-${suffix}`;
  await page.goto("/");
  await signIn(page, `browser-owner-${suffix}@example.com`, "Open my board");
  await createOpenCfp(page, slug);
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.goto(`/events/${slug}/cfp`);
  await fillIdea(page, "Saved before leaving");
  await reachOutlineQuestion(page, `browser-speaker-${suffix}@example.com`, {
    signedOut: true,
  });

  await page.evaluate(() => {
    const put = Object.getOwnPropertyDescriptor(
      IDBObjectStore.prototype,
      "put",
    );
    if (!put) throw new Error("This browser has no file storage.");
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("Storage is full.", "QuotaExceededError");
    };
    window.addEventListener("storage-restored", () =>
      Object.defineProperty(IDBObjectStore.prototype, "put", put),
    );
  });
  await page
    .getByLabel("Session outline")
    .setInputFiles("test/fixtures/outline.pdf");
  const unsaved = page
    .getByRole("alert")
    .filter({ hasText: "This browser could not save “outline.pdf”." });
  await expect(unsaved).toBeVisible();
  await page.getByRole("button", { name: "Sign in and submit" }).click();
  await expect(page.getByText("This file is not saved yet.")).toBeVisible();
  await expect(page).toHaveURL(`/events/${slug}/cfp`);

  await page.evaluate(() =>
    window.dispatchEvent(new Event("storage-restored")),
  );
  await unsaved.getByRole("button", { name: "Try saving again" }).click();
  await expect(unsaved).toBeHidden();
  await expect(page.getByText("This file is not saved yet.")).toBeHidden();
  await page.reload();
  await expect(page.getByText("Attached: outline.pdf")).toBeVisible();

  await page.getByRole("button", { name: "Remove file" }).click();
  await expect(page.getByText("Attached: outline.pdf")).toBeHidden();
  await expect.poll(() => storedFileCount(page)).toBe(0);
  await page.reload();
  await expect(page.getByLabel("Session outline")).toBeVisible();
  await expect(page.getByText("outline.pdf")).toBeHidden();
});

// Repair asked for issue report C04, on a proposal already sent: "Stop
// mismatched, invalid or undurable choices from submitting an earlier file or
// no file."
test("saves only the file shown on a submitted proposal", async ({ page }) => {
  const suffix = `${Date.now()}`;
  const slug = `browser-edited-file-${suffix}`;
  await page.goto("/");
  await signIn(page, `browser-owner-${suffix}@example.com`, "Open my board");
  await createOpenCfp(page, slug);
  await page.goto(`/events/${slug}/cfp`);
  await fillIdea(page, "Edited after sending");
  await reachOutlineQuestion(page, `browser-speaker-${suffix}@example.com`);
  const outline = page.getByLabel("Session outline");
  await outline.setInputFiles("test/fixtures/outline.pdf");
  await page.getByRole("button", { name: "Submit proposal" }).click();
  await expect(page.getByRole("link", { name: "outline.pdf" })).toBeVisible();

  const upload = "**/api/trpc/submissions.uploadFile*";
  const save = page.getByRole("button", { name: "Save proposal" });
  const replacement = {
    name: "second.pdf",
    mimeType: "application/pdf",
    buffer: readFileSync("test/fixtures/outline.pdf"),
  };
  await page.route(upload, (route) => route.abort());
  await outline.setInputFiles(replacement);
  await save.click();
  const failure = page.getByRole("alert");
  await expect(failure).toBeVisible();
  await outline.setInputFiles({ ...replacement, name: "third.pdf" });
  await expect(page.getByText("Attached: third.pdf")).toBeVisible();
  await expect(failure).toBeHidden();

  await page.unroute(upload);
  let release = () => {};
  const released = new Promise<void>((resolve) => (release = resolve));
  await page.route(upload, async (route) => {
    await released;
    await route.continue();
  });
  await save.click();
  await expect(outline).toBeDisabled();
  await expect(page.getByRole("button", { name: "Remove file" })).toBeHidden();
  release();
  await expect(page.getByText("Proposal saved")).toBeVisible();
  await expect(page.getByRole("link", { name: "third.pdf" })).toBeVisible();
});

async function fillIdea(page: Page, title: string) {
  await page.getByRole("textbox", { name: "Title" }).fill(title);
  await page
    .getByRole("textbox", { name: "Abstract" })
    .fill("What we learned moving a busy service between two databases.");
  await page.getByLabel("Format").selectOption("Talk");
  await page.getByLabel("Track").selectOption({ label: "Web systems" });
}

async function reachOutlineQuestion(
  page: Page,
  speakerEmail: string,
  { signedOut = false } = {},
) {
  await page.getByRole("button", { name: "Continue" }).click();
  await page
    .getByRole("textbox", { name: "Proposed speaker name" })
    .fill("Ines Okafor");
  await page
    .getByRole("textbox", { name: "Proposed speaker email" })
    .fill(speakerEmail);
  if (signedOut) await page.getByLabel("I’m the proposed speaker").check();
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Audience").selectOption("Experienced");
  await page
    .getByRole("textbox", { name: "Workshop requirements" })
    .fill("A whiteboard and sticky notes.");
}

function pdfOfSize(sizeBytes: number): Uint8Array {
  const bytes = new Uint8Array(sizeBytes).fill(32);
  bytes.set(readFileSync("test/fixtures/outline.pdf"));
  return bytes;
}

function storedFileCount(page: Page): Promise<number> {
  return page.evaluate(
    () =>
      new Promise<number>((resolve, reject) => {
        const opening = indexedDB.open("openboard-proposal-files");
        opening.onerror = () => reject(new Error("The database did not open."));
        opening.onsuccess = () => {
          const count = opening.result
            .transaction("files")
            .objectStore("files")
            .count();
          count.onsuccess = () => {
            opening.result.close();
            resolve(count.result);
          };
        };
      }),
  );
}
