import { expect, test } from "@playwright/test";
import { z } from "zod";

const scheduleSchema = z.object({
  revision: z.number(),
  items: z.array(z.object({ title: z.string() })),
});

// Intent: a published revision is the same in every public output of a newly
// deployed preview, and a failed comparison names the status it got.
test("serves one published revision through every public output", async ({
  page,
}) => {
  const slug = "preview-schedule";
  // The page reports a failed request only as a missing heading, so the run's
  // output has to name the status itself.
  page.on("response", (response) => {
    if (response.status() >= 400) {
      console.log(`HTTP ${response.status()} from ${response.url()}`);
    }
  });

  // Other programs read these two outputs directly, so no user action on the
  // page requests them.
  const scheduleResponse = await page.request.get(
    `/api/v1/events/${slug}/schedule`,
    { headers: { "Accept-Encoding": "identity" } },
  );
  // As above: calendar apps request this address, the page never does.
  const calendarResponse = await page.request.get(
    `/api/v1/events/${slug}/schedule.ics`,
    { headers: { "Accept-Encoding": "identity" } },
  );
  await expect(scheduleResponse).toBeOK();
  await expect(calendarResponse).toBeOK();

  const schedule = scheduleSchema.parse(await scheduleResponse.json());
  const calendar = await calendarResponse.text();
  expect(schedule.revision).toBe(1);
  expect(schedule.items).toEqual([{ title: "Preview schedule check" }]);
  expect(calendar).toContain("X-OPENBOARD-REVISION:1\r\n");
  expect(calendar).toContain("SUMMARY:Preview schedule check\r\n");

  await page.goto(`/events/${slug}/schedule`);
  await expect(page.getByText("Published agenda · revision 1")).toBeVisible({
    timeout: 15_000,
  });
  await expect(
    page.getByText("Preview schedule check", { exact: true }),
  ).toBeVisible();
});
