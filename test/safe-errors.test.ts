import { expect, test } from "vitest";

import { createLargeEvent } from "./large-event";
import { callTrpc, signIn, testEnvironment, workerFetch } from "./support";

// Intent: the combined QA report's finding that a failed read showed signed-out
// visitors database text and internal identifiers.
test("answers unexpected database failures without database detail", async () => {
  const owner = await signIn("safe-errors-owner@example.com");
  const { slug } = await createLargeEvent(owner.cookie, "safe-errors");
  await testEnvironment.DB.exec(
    "ALTER TABLE agenda_publications RENAME TO agenda_publications_missing;",
  );
  try {
    const page = await callTrpc(
      "agendas.published",
      { slug },
      undefined,
      "query",
    );
    expect(page).toEqual({
      status: 500,
      body: {
        error: {
          message: "Something went wrong. Try again in a moment.",
          data: { code: "INTERNAL_SERVER_ERROR", httpStatus: 500 },
        },
      },
    });

    for (const path of ["schedule", "schedule.ics"]) {
      const response = await workerFetch(`/api/v1/events/${slug}/${path}`);
      expect(response.status).toBe(500);
      expect(response.headers.get("cache-control")).toBe("no-store");
      expect(response.headers.get("access-control-allow-origin")).toBe("*");
      expect(await response.json()).toEqual({
        code: "SCHEDULE_UNAVAILABLE",
        message: "The schedule could not be loaded. Try again in a moment.",
      });
    }
  } finally {
    await testEnvironment.DB.exec(
      "ALTER TABLE agenda_publications_missing RENAME TO agenda_publications;",
    );
  }

  const missing = await callTrpc(
    "agendas.published",
    { slug },
    undefined,
    "query",
  );
  expect(missing.status).toBe(404);
  expect(missing.body).toMatchObject({
    error: { message: "This event has no published agenda." },
  });
});
