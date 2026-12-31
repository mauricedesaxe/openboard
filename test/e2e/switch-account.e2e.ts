import { expect, test, type Page } from "@playwright/test";

import { completeSignIn, requestSignInCode, signIn } from "./support";

// Intent: the next person in a tab never sees the previous person's private
// data or address, and the same person returns to their page (QA groups H01 and
// M02).

declare global {
  interface Window {
    privateSightings: string[];
  }
}

test.setTimeout(60_000);

for (const { network, delayMs } of [
  { network: "fast", delayMs: 0 },
  { network: "slow", delayMs: 800 },
]) {
  test(`never shows the previous person's board on a ${network} network`, async ({
    page,
  }) => {
    const suffix = `${network}-${Date.now()}`;
    const slug = `private-${suffix}`;
    const invited = `invited-${suffix}@example.com`;
    const first = `first-${suffix}@example.com`;
    const second = `second-${suffix}@example.com`;
    await page.goto("/");
    await signIn(page, first, "Open my board");
    await createEvent(page, slug);
    await mutate(page, "eventTeam.invite", {
      slug,
      email: invited,
      role: "reviewer",
    });
    await page.goto("/");
    await page
      .getByRole("main")
      .getByRole("link", { name: "Quiet Board" })
      .click();
    // The pending invitation joins the link's name once the event's counts load.
    await page
      .getByRole("navigation", { name: "Quiet Board navigation" })
      .getByRole("link", { name: /^Team/ })
      .click();
    await expect(page.getByText(invited)).toBeVisible();

    if (delayMs) {
      const devTools = await page.context().newCDPSession(page);
      await devTools.send("Network.emulateNetworkConditions", {
        downloadThroughput: -1,
        latency: delayMs,
        offline: false,
        uploadThroughput: -1,
      });
      // Leaves the first person's reads unanswered while the account changes.
      await page.getByRole("link", { name: "Rooms" }).click();
      await page.getByRole("link", { name: "Events", exact: true }).click();
    }
    await page.getByRole("button", { name: "Sign out" }).click();
    await expect(page).toHaveURL("/sign-in");
    await watchFor(page, ["Quiet Board", slug, invited, first]);

    await requestSignInCode(page, second);
    await completeSignIn(page, "Open my board");
    await expect(page).toHaveURL("/");
    await expect(page.getByText(second)).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "No events yet" }),
    ).toBeVisible();
    expect(await page.evaluate(() => window.privateSightings)).toEqual([]);
  });
}

test("ignores a late reply that would open the previous person's event", async ({
  page,
}) => {
  const suffix = `${Date.now()}`;
  const slug = `late-${suffix}`;
  const second = `late-second-${suffix}@example.com`;
  await page.goto("/");
  await signIn(page, `late-first-${suffix}@example.com`, "Open my board");
  await page.goto("/events/new");
  await page.getByRole("textbox", { name: "Event name" }).fill("Late Board");
  await page.getByRole("textbox", { name: "Slug" }).fill(slug);
  await page.getByLabel("Starts").fill("2027-08-10");
  await page.getByLabel("Ends").fill("2027-08-12");

  let release = () => {};
  const held = new Promise<void>((resolve) => (release = resolve));
  let answered = () => {};
  const delivered = new Promise<void>((resolve) => (answered = resolve));
  await page.route("**/api/trpc/events.create*", async (route) => {
    const response = await route.fetch();
    await held;
    await route.fulfill({ response });
    answered();
  });
  await page.getByRole("button", { name: "Create event" }).click();
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/sign-in");
  await watchFor(page, ["Late Board", slug]);
  const code = await requestSignInCode(page, second);
  // The held reply keeps the network busy, so no helper that waits for it.
  await page.getByRole("textbox", { name: "Sign-in code" }).fill(code);
  await page.getByRole("button", { name: "Open my board" }).click();
  await expect(page.getByText(second)).toBeVisible();
  await expect(page).toHaveURL("/");

  const address = page.url();
  release();
  await delivered;
  await page.getByRole("link", { name: "My tasks" }).click();
  await expect(page).toHaveURL("/tasks");
  await page.goBack();
  await expect(page).toHaveURL(address);
  expect(await page.evaluate(() => window.privateSightings)).toEqual([]);
});

test("returns the same person after their session ends and nobody else", async ({
  page,
}) => {
  const suffix = `${Date.now()}`;
  const slug = `ended-${suffix}`;
  const owner = `ended-owner-${suffix}@example.com`;
  const network = `2001:db8:e:${(Date.now() % 65_536).toString(16)}::1`;
  await page.goto("/");
  await signIn(page, owner, "Open my board");
  await createEvent(page, slug);

  await page.goto(`/events/${slug}/tracks`);
  await loseSessionThenAct(page, network);
  await signIn(page, owner, "Open my board");
  await expect(page).toHaveURL(`/events/${slug}/tracks`);

  await loseSessionThenAct(page, network);
  await page.reload();
  await page.goto("/sign-in?returnTo=%2Finvitations%2Fanother-invitation");
  await expect(page.getByText("Invitation access")).toBeVisible();
  await expect(page.getByText("Your session ended.")).toHaveCount(0);
  await page.goto("/sign-in");
  await signIn(page, `ended-other-${suffix}@example.com`, "Open my board");
  await expect(page).toHaveURL("/");
});

test("keeps the previous person's pages private when the next person goes back", async ({
  page,
}) => {
  const suffix = `${Date.now()}`;
  const slug = `back-${suffix}`;
  await page.goto("/");
  await signIn(page, `back-owner-${suffix}@example.com`, "Open my board");
  await createEvent(page, slug);
  await page.goto(`/events/${slug}/tracks`);
  await page.getByRole("link", { name: "Rooms" }).click();
  await expect(page).toHaveURL(`/events/${slug}/rooms`);
  await page.getByRole("button", { name: "Sign out" }).click();
  await expect(page).toHaveURL("/sign-in");

  await page.goBack();
  await expect(
    page.getByRole("heading", { name: "Start with your email" }),
  ).toBeVisible();
  await expect(page).toHaveURL("/sign-in");
  await signIn(page, `back-other-${suffix}@example.com`, "Open my board");
  await expect(page).toHaveURL("/");
});

async function loseSessionThenAct(page: Page, network: string): Promise<void> {
  await page.getByRole("textbox", { name: "New track name" }).fill("Platforms");
  // Ends the session on the server only, as an expiry would.
  const cookies = await page.context().cookies();
  // page.request leaves the open page unaware of it.
  const ended = await page.request.post("/api/auth/sign-out", {
    data: {},
    headers: {
      "CF-Connecting-IP": network,
      Origin: new URL(page.url()).origin,
    },
  });
  expect(ended.ok()).toBe(true);
  await page.context().addCookies(cookies);
  await page.getByRole("button", { name: "Add", exact: true }).click();
  await expect(page).toHaveURL("/sign-in");
  await expect(page.getByText("Your session ended.")).toBeVisible();
}

/** Records private text in any committed frame from now on. */
async function watchFor(page: Page, secrets: string[]): Promise<void> {
  await page.evaluate((texts) => {
    window.privateSightings = [];
    const look = () => {
      const shown = `${document.body.textContent} ${window.location.href}`;
      for (const text of texts) {
        if (shown.includes(text)) window.privateSightings.push(text);
      }
    };
    look();
    new MutationObserver(look).observe(document.body, {
      characterData: true,
      childList: true,
      subtree: true,
    });
  }, secrets);
}

function createEvent(page: Page, slug: string): Promise<void> {
  return mutate(page, "events.create", {
    name: "Quiet Board",
    slug,
    startsOn: "2027-08-10",
    endsOn: "2027-08-12",
    timezone: "Europe/Berlin",
  });
}

async function mutate(page: Page, path: string, input: unknown): Promise<void> {
  // Fixture data only: the journey under test starts after it exists.
  const response = await page.request.post(`/api/trpc/${path}`, {
    data: input,
  });
  expect(response.ok()).toBe(true);
}
