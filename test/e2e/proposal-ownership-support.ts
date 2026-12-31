import { readdirSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";

import {
  expect,
  type Browser,
  type BrowserContext,
  type Page,
} from "@playwright/test";

import { stateFolder } from "./state-folder";
import { createOpenCfp, signIn } from "./support";

const outline = "test/fixtures/outline.pdf";

function readDatabase<Row>(query: string, ...values: string[]): Row[] {
  const folder = `${stateFolder()}/v3/d1/miniflare-D1DatabaseObject`;
  const file = readdirSync(folder).find(
    (name) => name.endsWith(".sqlite") && name !== "metadata.sqlite",
  );
  const database = new DatabaseSync(`${folder}/${file}`, { readOnly: true });
  try {
    // Row is the caller's statement of the columns its own query selects.
    return database.prepare(query).all(...values) as Row[];
  } finally {
    database.close();
  }
}

function recordedFor(eventSlug: string, uploaders: [string, string, string]) {
  const [counts] = readDatabase<Record<string, number>>(
    `WITH event AS (SELECT id FROM events WHERE slug = ?),
      proposals AS (SELECT id FROM submissions WHERE event_id IN event),
      people AS (SELECT id FROM submission_speakers WHERE submission_id IN proposals)
    SELECT
      (SELECT count(*) FROM proposals) AS submissions,
      (SELECT count(*) FROM people) AS speakers,
      (SELECT count(*) FROM submission_speaker_invitations
        WHERE submission_speaker_id IN people) AS invitations,
      (SELECT count(*) FROM stored_files
        JOIN user ON user.id = stored_files.uploaded_by_user_id
        WHERE user.email IN (?, ?, ?)) AS files`,
    eventSlug,
    ...uploaders,
  );
  const owners = readDatabase<{ email: string }>(
    `SELECT user.email FROM submissions
      JOIN user ON user.id = submissions.owner_user_id
      JOIN events ON events.id = submissions.event_id
      WHERE events.slug = ?`,
    eventSlug,
  ).map(({ email }) => email);
  return { ...counts, owners };
}

export function codesSentTo(email: string): number {
  return readDatabase(
    "SELECT id FROM verification WHERE identifier LIKE ?",
    `%${email}`,
  ).length;
}

// What a browser does when it evicts file storage and keeps local storage.
export async function clearSavedFiles(page: Page) {
  await page.evaluate(async () => {
    const database = await new Promise<IDBDatabase>((resolve, reject) => {
      const request = indexedDB.open("openboard-proposal-files");
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(new Error("No file database."));
    });
    await new Promise<void>((resolve) => {
      const transaction = database.transaction("files", "readwrite");
      transaction.oncomplete = () => resolve();
      transaction.objectStore("files").clear();
    });
    database.close();
  });
}

const SAVES_ALLOWED = "file-saves-allowed";

// What a browser with full storage does, until allowFileSaves.
export async function refuseFileSaves(page: Page) {
  await page.addInitScript((allowed) => {
    const put = Object.getOwnPropertyDescriptor(
      IDBObjectStore.prototype,
      "put",
    );
    if (!put || window.sessionStorage.getItem(allowed)) return;
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("Storage is full.", "QuotaExceededError");
    };
    window.addEventListener(allowed, () =>
      Object.defineProperty(IDBObjectStore.prototype, "put", put),
    );
  }, SAVES_ALLOWED);
}

export async function allowFileSaves(page: Page) {
  await page.evaluate((allowed) => {
    // Later loads of this tab read the mark, because the init script runs again.
    window.sessionStorage.setItem(allowed, "yes");
    window.dispatchEvent(new Event(allowed));
  }, SAVES_ALLOWED);
}

export async function readLocal(page: Page, key: string) {
  return page.evaluate((name) => window.localStorage.getItem(name), key);
}

// Writes the browser storage exactly as the version before owner-bound drafts left it.
export async function saveEarlierDraft(
  page: Page,
  key: string,
  { slug, title, email }: { slug: string; title: string; email: string },
) {
  const [track] = readDatabase<{ id: string }>(
    "SELECT tracks.id FROM tracks JOIN events ON events.id = tracks.event_id WHERE events.slug = ?",
    slug,
  );
  if (!track) throw new Error("Expected the CFP to have a track.");
  const clientDraftId = crypto.randomUUID();
  const saved = JSON.stringify({
    clientDraftId,
    step: 2,
    coreAnswers: {
      title,
      abstract: "How a small harbour team rebuilt its timetable service.",
      format: "Talk",
      track: track.id,
      speakerName: "Ada Moreno",
      speakerEmail: email,
    },
    customAnswers: { audience: "Experienced", requirements: "A whiteboard." },
    fileAnswers: {},
    submitAfterSignIn: true,
  });
  await page.evaluate(
    async ({ draftId, name, value }) => {
      window.localStorage.setItem(name, value);
      const database = await new Promise<IDBDatabase>((resolve, reject) => {
        const request = indexedDB.open("openboard-proposal-files", 1);
        request.onupgradeneeded = () =>
          request.result.createObjectStore("files");
        request.onsuccess = () => resolve(request.result);
        request.onerror = () => reject(new Error("No file database."));
      });
      await new Promise<void>((resolve) => {
        const transaction = database.transaction("files", "readwrite");
        transaction.oncomplete = () => resolve();
        transaction.objectStore("files").put(
          {
            file: new File(["%PDF-1.4 saved outline"], "saved-outline.pdf", {
              type: "application/pdf",
            }),
            uploadId: crypto.randomUUID(),
          },
          `${draftId}:outline`,
        );
      });
      database.close();
    },
    { draftId: clientDraftId, name: key, value: saved },
  );
  return saved;
}

export function codeSentTo(page: Page, email: string) {
  return page.getByText(`Enter the six-digit code sent to ${email}.`);
}

export async function signOut(page: Page) {
  await page.goto("/");
  await page.getByRole("button", { name: "Sign out" }).click();
  await page.waitForURL(/\/sign-in/);
}

export async function noticeSession(page: Page) {
  await page.evaluate(() => {
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

export async function replaceSession(
  target: BrowserContext,
  source: BrowserContext,
) {
  await target.clearCookies();
  await target.addCookies(await source.cookies());
}

export async function loseNextSubmitResponse(page: Page) {
  await page.route(
    /\/api\/trpc\/submissions\.submit/,
    async (route) => {
      await route.fetch();
      await route.abort("connectionreset");
    },
    { times: 1 },
  );
}

export const nothing = {
  submissions: 0,
  speakers: 0,
  invitations: 0,
  files: 0,
  owners: [],
};

export type ProposalCall = Awaited<ReturnType<typeof openProposalCall>>;

export async function openProposalCall(
  browser: Browser,
  context: BrowserContext,
) {
  const unique = crypto.randomUUID();
  const suffix = `${Date.now()}-${unique.slice(0, 8)}`;
  // Sign-in codes are limited for each network address, which every local test would share.
  await context.setExtraHTTPHeaders({
    "CF-Connecting-IP": `2001:db8:${unique.slice(0, 4)}:${unique.slice(4, 8)}::2`,
  });
  const slug = `ownership-${suffix}`;
  const ada = `ada-${suffix}@example.com`;
  const bea = `bea-${suffix}@example.com`;
  const grace = `grace-${suffix}@example.com`;
  const organizerEmail = `organizer-${suffix}@example.com`;
  const organizer = await browser.newContext();
  const organizerPage = await organizer.newPage();
  await organizerPage.goto("/");
  await signIn(organizerPage, organizerEmail, "Open my board");
  const cfp = await createOpenCfp(organizerPage, slug);
  await organizer.close();
  return {
    ada,
    bea,
    cfp,
    fillProposal: (
      page: Page,
      {
        speaker = { name: "Ada Moreno", email: ada },
        ...proposal
      }: {
        title: string;
        speaker?: { name: string; email: string };
        submitter?: string;
      },
    ) => fillProposal(page, slug, { ...proposal, speaker }),
    grace,
    organizerEmail,
    recorded: () => recordedFor(slug, [ada, bea, grace]),
    signInFromNotice: (page: Page, email: string) =>
      signInFromNotice(page, slug, email),
    slug,
    visitCfp: (page: Page) => visitCfp(page, slug),
  };
}

async function visitCfp(page: Page, slug: string) {
  await page.goto(`/events/${slug}/cfp`);
  await expect(page.locator(".public-form-actions")).toBeVisible();
}

async function signInFromNotice(page: Page, slug: string, email: string) {
  await page
    .getByRole("status")
    .getByRole("link", { name: "Sign in", exact: true })
    .click();
  await signIn(page, email, "Return to proposal");
  await expect(page).toHaveURL(new RegExp(`/events/${slug}/cfp$`));
  await expect(page.locator(".public-form-actions")).toBeVisible();
}

async function fillProposal(
  page: Page,
  slug: string,
  {
    title,
    speaker,
    submitter = speaker.email,
  }: {
    title: string;
    speaker: { name: string; email: string };
    submitter?: string;
  },
) {
  await visitCfp(page, slug);
  await page.getByRole("textbox", { name: "Title" }).fill(title);
  await page
    .getByRole("textbox", { name: "Abstract" })
    .fill("How a small harbour team rebuilt its timetable service.");
  await page.getByLabel("Format").selectOption("Talk");
  await page.getByLabel("Track").selectOption({ label: "Web systems" });
  await page.getByRole("button", { name: "Continue" }).click();
  await page
    .getByRole("textbox", { name: "Proposed speaker name" })
    .fill(speaker.name);
  await page
    .getByRole("textbox", { name: "Proposed speaker email" })
    .fill(speaker.email);
  const role = page.getByRole("group", { name: "Who is submitting?" });
  // A signed-in applicant is already named by the account.
  if (await role.isVisible()) {
    if (submitter === speaker.email) {
      await role.getByLabel("I’m the proposed speaker").check();
    } else {
      await role.getByLabel("I’m submitting for someone else").check();
      await role.getByRole("textbox", { name: "Your email" }).fill(submitter);
    }
  }
  await page.getByRole("button", { name: "Continue" }).click();
  await page.getByLabel("Audience").selectOption("Experienced");
  await page
    .getByRole("textbox", { name: "Workshop requirements" })
    .fill("A whiteboard and sticky notes.");
  await page.getByLabel("Session outline").setInputFiles(outline);
  await expect(page.getByText("Attached: outline.pdf")).toBeVisible();
}

export async function expectReceipt(page: Page, title: string) {
  await expect(page).toHaveURL(/\/submissions\/[0-9a-f-]+$/, {
    timeout: 15_000,
  });
  await expect(page.getByRole("heading", { name: title })).toBeVisible();
}

export async function expectNothingOf(page: Page, texts: string[]) {
  const fields = await page.locator("input, textarea, select").all();
  const shown = [
    await page.locator("body").innerText(),
    ...(await Promise.all(fields.map((field) => field.inputValue()))),
  ].join("\n");
  for (const text of texts) expect(shown).not.toContain(text);
}
