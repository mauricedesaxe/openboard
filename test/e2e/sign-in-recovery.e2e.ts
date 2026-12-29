import { expect, test, type Page } from "@playwright/test";

// Intent: a refused or interrupted sign-in or sign-out says what happened and
// can be retried (QA groups H02, M02 and L01).

declare global {
  interface Window {
    shownWaits: string[];
  }
}

test("signs in five people who share one network", async ({ browser }) => {
  const suffix = Date.now();
  const network = sharedNetwork();
  for (const name of ["ana", "ben", "chloe", "dev", "eva"]) {
    const context = await browser.newContext({ extraHTTPHeaders: network });
    const page = await context.newPage();
    const email = `${name}-${suffix}@example.com`;
    const code = await askForCode(page, email);
    await enterCode(page, code);
    await expect(page.getByText(email)).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "The program starts here." }),
    ).toBeVisible();
    await context.close();
  }
});

test("keeps a correct code when quick mistakes reach the limit", async ({
  browser,
}) => {
  const context = await browser.newContext({
    extraHTTPHeaders: sharedNetwork(),
  });
  const page = await context.newPage();
  const code = await askForCode(page, `quick-${Date.now()}@example.com`);
  for (const offset of [1, 2, 3]) {
    await enterCode(
      page,
      String((Number(code) + offset) % 1_000_000).padStart(6, "0"),
    );
    await expect(page.getByRole("alert")).toContainText(
      "That code is invalid or expired.",
    );
  }

  await enterCode(page, code);
  await expect(page.getByRole("alert")).toContainText("It may still be right.");
  await expect(page.getByRole("timer")).toHaveText(
    /^Try again in (0:5\d|1:00)$/,
  );
  await expect(codeInput(page)).toHaveValue(code);
  await expect(openBoard(page)).toBeDisabled();
  await expect(page.getByRole("button", { name: "Resend code" })).toBeEnabled();
  await context.close();
});

test("keeps all six digits of a code pasted with a space", async ({ page }) => {
  await page.setExtraHTTPHeaders(sharedNetwork());
  await page.goto("/sign-in");
  await expect(page.getByText("Owner access")).toHaveCount(0);
  const code = await askForCode(page, `paste-${Date.now()}@example.com`);
  await codeInput(page).focus();
  await page.evaluate(
    (text) => document.execCommand("insertText", false, text),
    `${code.slice(0, 3)} ${code.slice(3)}`,
  );
  await expect(codeInput(page)).toHaveValue(code);
  await openBoard(page).click();
  await expect(page).toHaveURL("/");
});

test("retries a code request, a verification and a sign-out after the connection drops", async ({
  page,
}) => {
  const email = `reconnect-${Date.now()}@example.com`;
  await page.setExtraHTTPHeaders(sharedNetwork());
  await page.goto("/sign-in");
  await page.getByRole("textbox", { name: "Email address" }).fill(email);

  await page.route("**/api/auth/**", (route) => route.abort());
  const send = page.getByRole("button", { name: "Send sign-in code" });
  await send.click();
  await expect(page.getByRole("alert")).toContainText("Check your connection");
  await page.unroute("**/api/auth/**");
  await send.click();
  const code = await capturedCode(page);

  await page.route("**/api/auth/**", (route) => route.abort());
  await enterCode(page, code);
  await expect(page.getByRole("alert")).toContainText("Check your connection");
  await expect(codeInput(page)).toHaveValue(code);
  await page.unroute("**/api/auth/**");
  await openBoard(page).click();
  await expect(page).toHaveURL("/");

  await page.route("**/api/auth/**", (route) => route.abort());
  const signOut = page.getByRole("button", { name: "Sign out" });
  await signOut.click();
  await expect(page.getByRole("alert")).toContainText(
    "We couldn’t confirm that you’re signed out.",
  );
  await page.unroute("**/api/auth/**");

  await page.route("**/api/auth/sign-out", (route) => route.abort());
  await signOut.click();
  await expect(page.getByRole("alert")).toContainText(
    "You’re still signed in.",
  );
  await page.unroute("**/api/auth/sign-out");

  await signOut.click();
  await expect(page).toHaveURL("/sign-in");
  expect(await signedIn(page)).toBe(false);
});

test("checks the next person's code after the first sign-in could not open", async ({
  page,
}) => {
  const suffix = Date.now();
  const second = `next-${suffix}@example.com`;
  await page.setExtraHTTPHeaders(sharedNetwork());
  const code = await askForCode(page, `unopened-${suffix}@example.com`);
  await page.route("**/api/auth/get-session*", (route) => route.abort());
  await enterCode(page, code);
  await expect(page.getByRole("alert")).toContainText("Your code worked");

  await page.getByRole("button", { name: "Use another email" }).click();
  await page.getByRole("textbox", { name: "Email address" }).fill(second);
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  const secondCode = await capturedCode(page);
  await page.unroute("**/api/auth/get-session*");
  await enterCode(page, secondCode);
  await expect(page).toHaveURL("/");
  await expect(page.getByText(second)).toBeVisible();
});

test("starts the next sign-in at the email step after a verification reply was lost", async ({
  page,
}) => {
  const email = `lost-verify-${Date.now()}@example.com`;
  await page.setExtraHTTPHeaders(sharedNetwork());
  const code = await askForCode(page, email);
  await page.route("**/api/auth/sign-in/email-otp", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await enterCode(page, code);
  await expect(page).toHaveURL("/");

  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/sign-in");
  await expect(
    page.getByRole("heading", { name: "Start with your email" }),
  ).toBeVisible();
  await expect(page.getByText(email)).toHaveCount(0);
});

test("does not open another person's live session when a verification is lost", async ({
  page,
}) => {
  const suffix = Date.now();
  const first = `live-first-${suffix}@example.com`;
  await page.setExtraHTTPHeaders(sharedNetwork());
  const code = await askForCode(page, first);
  await page.route("**/api/auth/get-session*", (route) => route.abort());
  await enterCode(page, code);
  await expect(page.getByRole("alert")).toContainText("Your code worked");

  await page.getByRole("button", { name: "Use another email" }).click();
  await page
    .getByRole("textbox", { name: "Email address" })
    .fill(`live-second-${suffix}@example.com`);
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  const secondCode = await capturedCode(page);
  await page.unroute("**/api/auth/get-session*");
  await page.route("**/api/auth/sign-in/email-otp", (route) => route.abort());
  await enterCode(page, secondCode);
  await expect(page.getByRole("alert")).toContainText("Check your connection");
  await expect(page.getByText(first)).toHaveCount(0);
});

test("shows the true wait from its first frame however long the page was open", async ({
  page,
}) => {
  await page.setExtraHTTPHeaders(sharedNetwork());
  await page.clock.install();
  const code = await askForCode(page, `first-frame-${Date.now()}@example.com`);
  await page.clock.fastForward("03:00");
  await page.evaluate(() => {
    window.shownWaits = [];
    new MutationObserver(() => {
      const wait = document.querySelector("[role=timer] strong")?.textContent;
      if (wait) window.shownWaits.push(wait);
    }).observe(document.body, {
      characterData: true,
      childList: true,
      subtree: true,
    });
  });
  for (const offset of [1, 2, 3]) {
    await enterCode(
      page,
      String((Number(code) + offset) % 1_000_000).padStart(6, "0"),
    );
    await expect(page.getByRole("alert")).toContainText("invalid or expired");
  }
  await enterCode(page, code);
  await expect(page.getByRole("timer")).toBeVisible();
  const [firstWait] = await page.evaluate(() => window.shownWaits);
  expect(firstWait).toMatch(/^(0:[45]\d|1:00)$/);
});

test("signs in and out on a browser without AbortSignal.any", async ({
  page,
}) => {
  // The build targets Safari 16.4 and Chrome 111, which lack it.
  await page.addInitScript(() => Reflect.deleteProperty(AbortSignal, "any"));
  await page.setExtraHTTPHeaders(sharedNetwork());
  const email = `older-browser-${Date.now()}@example.com`;
  const code = await askForCode(page, email);
  expect(await page.evaluate(() => "any" in AbortSignal)).toBe(false);
  await enterCode(page, code);
  await expect(page).toHaveURL("/");
  await expect(page.getByText(email)).toBeVisible();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/sign-in");
  expect(await signedIn(page)).toBe(false);
});

test("offers a retry when a session check stalls", async ({ page }) => {
  test.setTimeout(60_000);
  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  await page.route("**/api/auth/get-session*", async (route) => {
    await held;
    await route.abort();
  });
  await page.goto("/sign-in");
  await expect(page.getByText("We couldn’t check your session.")).toBeVisible({
    timeout: 20_000,
  });
  release();
  await page.unrouteAll({ behavior: "ignoreErrors" });
  await page.getByRole("button", { name: "Try again" }).click();
  await expect(
    page.getByRole("heading", { name: "Start with your email" }),
  ).toBeVisible();
});

test("finishes a sign-out whose reply was lost", async ({ page }) => {
  await page.setExtraHTTPHeaders(sharedNetwork());
  const code = await askForCode(page, `lost-reply-${Date.now()}@example.com`);
  await enterCode(page, code);
  await page.route("**/api/auth/sign-out", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/sign-in");
  expect(await signedIn(page)).toBe(false);
});

function sharedNetwork(): Record<string, string> {
  const group = () => Math.floor(Math.random() * 65_536).toString(16);
  return { "CF-Connecting-IP": `2001:db8:${group()}:${group()}::1` };
}

function codeInput(page: Page) {
  return page.getByRole("textbox", { name: "Sign-in code" });
}

function openBoard(page: Page) {
  return page.getByRole("button", { name: "Open my board" });
}

async function askForCode(page: Page, email: string): Promise<string> {
  await page.goto("/sign-in");
  await page.getByRole("textbox", { name: "Email address" }).fill(email);
  await page.getByRole("button", { name: "Send sign-in code" }).click();
  return capturedCode(page);
}

async function capturedCode(page: Page): Promise<string> {
  const code = await page.locator(".dev-code strong").textContent();
  expect(code).toMatch(/^\d{6}$/);
  return code ?? "";
}

async function enterCode(page: Page, code: string): Promise<void> {
  await codeInput(page).fill(code);
  await openBoard(page).click();
}

async function signedIn(page: Page): Promise<boolean> {
  // Asks the server directly, because the page may only believe it signed out.
  const response = await page.request.get("/api/auth/get-session");
  return Boolean(await response.json());
}
