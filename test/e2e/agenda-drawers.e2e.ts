import { expect, test, type Page } from "@playwright/test";

import {
  hold,
  inspector,
  openAgenda,
  titles,
  twoEvents,
} from "./agenda-support";

// Intent: the agenda QA repairs - closed drawers take no keyboard input, and the open one
// on top keeps focus until it closes.

test("keeps the keyboard out of closed drawers and returns focus", async ({
  page,
}) => {
  const [slug] = await twoEvents(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openAgenda(page, slug);
  const before = await titles(page, slug);

  let writes = 0;
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().includes("/api/trpc/")) {
      writes += 1;
    }
  });
  await page.locator("body").press("Tab");
  for (let presses = 0; presses < 60; presses += 1) {
    const focused = await page.evaluate(() => {
      const element = document.activeElement;
      if (!element || element === document.body) return "none";
      const box = element.getBoundingClientRect();
      const inDrawer = element.closest(".app-sidebar, .agenda-palette");
      return inDrawer || box.right <= 0 ? element.outerHTML : "visible";
    });
    expect(["visible", "none"], focused).toContain(focused);
    await page.keyboard.press("Tab");
  }

  const menu = page.getByRole("button", { name: "Open navigation" });
  await menu.focus();
  await page.keyboard.press("Enter");
  await expectFocusStaysIn(page, ".app-sidebar, .navigation-toggle");
  await page.keyboard.press("Escape");
  await expect(menu).toBeFocused();
  await expect(menu).toHaveAttribute("aria-expanded", "false");

  const add = page.getByRole("button", { name: "Add to agenda" });
  await add.focus();
  await page.keyboard.press("Enter");
  await expect(
    page.getByRole("dialog", { name: "Add to agenda" }),
  ).toBeVisible();
  await expectFocusStaysIn(page, ".agenda-palette");
  // The menu opens over the palette, and closing it goes back to the palette.
  const palette = page.locator(".agenda-palette");
  await menu.click();
  await expectFocusStaysIn(page, ".app-sidebar, .navigation-toggle");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expect(palette).toHaveClass(/is-open/);
  await expectFocusStaysIn(page, ".agenda-palette");
  await page.keyboard.press("Escape");
  await expect(palette).not.toHaveClass(/is-open/);
  await expect(add).toBeFocused();

  const card = page
    .locator("[tabindex]", { has: page.locator(".agenda-calendar-card") })
    .last();
  await card.focus();
  await page.keyboard.press("Enter");
  await expect(inspector(page)).toBeVisible();
  await expectFocusStaysIn(page, ".agenda-inspector");
  await menu.click();
  await expectFocusStaysIn(page, ".app-sidebar, .navigation-toggle");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expectFocusStaysIn(page, ".agenda-inspector");
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);
  await expect(card).toBeFocused();
  expect(await titles(page, slug)).toEqual(before);
  expect(writes).toBe(0);
});

test("keeps the menu in charge when a new block opens under it", async ({
  page,
}) => {
  const [slug] = await twoEvents(page);
  await page.setViewportSize({ width: 390, height: 844 });
  await openAgenda(page, slug);
  const menu = page.getByRole("button", { name: "Open navigation" });

  const release = await hold(page, "agendas.placeService");
  await page.getByRole("button", { name: "Add to agenda" }).click();
  await page
    .locator(".agenda-palette")
    .getByRole("button", { name: /New service block/ })
    .click();
  await release.started;
  await menu.click();
  release.now();
  await expect(inspector(page)).toBeAttached();
  await expectFocusStaysIn(page, ".app-sidebar, .navigation-toggle");
  await page.keyboard.press("Escape");
  await expect(menu).toHaveAttribute("aria-expanded", "false");
  await expectFocusStaysIn(page, ".agenda-inspector");
  await page.keyboard.press("Escape");
  await expect(inspector(page)).toHaveCount(0);
});

async function expectFocusStaysIn(page: Page, selector: string) {
  for (const key of ["Tab", "Shift+Tab"]) {
    for (let presses = 0; presses < 25; presses += 1) {
      const inside = await page.evaluate(
        (allowed) => Boolean(document.activeElement?.closest(allowed)),
        selector,
      );
      expect(inside, `${key} ${presses}`).toBe(true);
      await page.keyboard.press(key);
    }
  }
}
