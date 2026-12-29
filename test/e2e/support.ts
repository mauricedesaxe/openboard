import { expect, type APIRequestContext, type Page } from "@playwright/test";
import { z } from "zod";

export async function requestSignInCode(
  page: Page,
  email: string,
): Promise<string> {
  const addressSuffix = [...email]
    .reduce((hash, character) => (hash * 31 + character.charCodeAt(0)) >>> 0, 0)
    .toString(16)
    .padStart(8, "0");
  await page.setExtraHTTPHeaders({
    "CF-Connecting-IP": `2001:db8:${addressSuffix.slice(0, 4)}:${addressSuffix.slice(4)}::1`,
  });
  await page.getByRole("textbox", { name: "Email address" }).fill(email);
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  const code = await page.locator(".dev-code strong").textContent();
  expect(code).toMatch(/^\d{6}$/);
  return code ?? "";
}

export async function signIn(
  page: Page,
  email: string,
  buttonName: string,
): Promise<void> {
  const code = await requestSignInCode(page, email);
  await submitSignInCode(page, code, buttonName);
}

export async function completeSignIn(
  page: Page,
  buttonName: string,
): Promise<void> {
  const code = await page.locator(".dev-code strong").textContent();
  expect(code).toMatch(/^\d{6}$/);
  await submitSignInCode(page, code ?? "", buttonName);
}

async function submitSignInCode(
  page: Page,
  code: string,
  buttonName: string,
): Promise<void> {
  await page.getByRole("textbox", { name: "Sign-in code" }).fill(code);
  await Promise.all([
    page.waitForURL((url) => !url.pathname.startsWith("/sign-in")),
    page.getByRole("button", { name: buttonName }).click(),
  ]);
  await page.waitForLoadState("networkidle");
}

export async function signedInUserId(
  request: APIRequestContext,
): Promise<string> {
  const response = await request.get("/api/auth/get-session");
  // Better Auth answers null for a signed-out visitor and the user otherwise.
  const session = (await response.json()) as { user: { id: string } } | null;
  if (!session) throw new Error("Expected a signed-in session.");
  return session.user.id;
}

export async function mutate(
  request: APIRequestContext,
  path: string,
  input: unknown,
): Promise<Record<string, unknown>>;
export async function mutate<T>(
  request: APIRequestContext,
  path: string,
  input: unknown,
  schema: z.ZodType<T>,
): Promise<T>;
export async function mutate(
  request: APIRequestContext,
  path: string,
  input: unknown,
  schema: z.ZodType = z.record(z.string(), z.unknown()),
): Promise<unknown> {
  const response = await request.post(`/api/trpc/${path}`, { data: input });
  if (!response.ok()) {
    throw new Error(`${path} failed: ${await response.text()}`);
  }
  return z
    .object({ result: z.object({ data: schema }) })
    .parse(await response.json()).result.data;
}

export async function createEvent(page: Page, slug: string): Promise<void> {
  const response = await page.request.post("/api/trpc/events.create", {
    data: {
      name: "Browser CFP Input Conference",
      slug,
      startsOn: "2028-08-10",
      endsOn: "2028-08-12",
      timezone: "Europe/Berlin",
    },
  });
  expect(response.ok()).toBe(true);
}

export async function createOpenCfp(
  page: Page,
  slug: string,
): Promise<Record<string, unknown>> {
  await mutate(page.request, "events.create", {
    name: "Browser Proposal Conference",
    slug,
    startsOn: "2027-08-10",
    endsOn: "2027-08-12",
    timezone: "Europe/Berlin",
  });
  await mutate(page.request, "tracks.create", { slug, name: "Web systems" });
  const draft = await mutate(page.request, "cfps.createDraft", {
    slug,
    name: "Share your browser story",
    deadline: "2027-04-30T21:59:00Z",
    formats: ["Talk", "Workshop"],
    customFields: [
      {
        key: "audience",
        label: "Audience",
        type: "single_select",
        required: true,
        options: ["Beginner", "Experienced"],
      },
      {
        key: "requirements",
        label: "Workshop requirements",
        type: "long_text",
        required: true,
        condition: { fieldKey: "audience", equals: "Experienced" },
      },
      {
        key: "outline",
        label: "Session outline",
        type: "file",
        required: true,
        acceptedTypes: ["application/pdf"],
        maxSizeMb: 1,
        condition: { fieldKey: "audience", equals: "Experienced" },
      },
    ],
  });
  const cfp = await mutate(page.request, "cfps.open", {
    slug,
    cfpId: draft.id,
    expectedDeadline: draft.deadline,
    name: draft.name,
    deadline: draft.deadline,
    formats: draft.formats,
    customFields: draft.customFields,
  });
  return cfp;
}

const versionBoardSchema = z.object({
  result: z.object({
    data: z.object({
      submissions: z.array(
        z.object({
          id: z.string(),
          revision: z.number(),
          decision: z.object({ revision: z.number() }),
        }),
      ),
    }),
  }),
});

export async function reviewVersions(
  request: APIRequestContext,
  slug: string,
  submissionId: unknown,
) {
  const response = await request.get(
    `/api/trpc/reviews.organizerBoard?input=${encodeURIComponent(JSON.stringify({ slug }))}`,
  );
  const board = versionBoardSchema.parse(await response.json()).result.data;
  const submission = board.submissions.find(({ id }) => id === submissionId);
  if (!submission) throw new Error("Expected the proposal on the board");
  return {
    expectedRevision: submission.decision.revision,
    expectedSubmissionRevision: submission.revision,
  };
}

export async function query(
  request: APIRequestContext,
  path: string,
  input: unknown,
): Promise<Record<string, unknown>> {
  const response = await request.get(
    `/api/trpc/${path}?input=${encodeURIComponent(JSON.stringify(input))}`,
  );
  // Every tRPC HTTP answer is one of these envelopes; a missing result throws below.
  const body = (await response.json()) as {
    result?: { data: Record<string, unknown> };
  };
  if (!response.ok() || !body.result) {
    throw new Error(`${path} failed with ${response.status()}`);
  }
  return body.result.data;
}
