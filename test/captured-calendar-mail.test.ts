import { env } from "cloudflare:workers";
import { expect, test } from "vitest";

import { sendConfiguredEmail } from "../src/server/email/transport";
import type { Environment } from "../src/server/environment";
import worker from "../src/worker";

// Intent: the agenda review's boundary for reading captured mail. Only the local and test
// environments answer, and only with the calendar mail of the address that was asked for.

const speaker = "calendar-speaker@example.com";
const capture = { email: { type: "capture" as const } };

test("shows only the asked address its captured calendar mail", async () => {
  const send = (to: string, subject: string, contentType: string) =>
    sendConfiguredEmail(capture, {
      idempotencyKey: `${to}:${subject}`,
      to,
      subject,
      text: "Private words",
      attachments: [
        {
          filename: "attachment",
          contentType,
          content: new TextEncoder().encode(`Attached to ${subject}`),
        },
      ],
    });
  const calendar = "text/calendar; method=REQUEST; charset=utf-8";
  await send(speaker, "Updated session", calendar);
  await send(speaker, "Travel details", "text/plain");
  await send("someone-else@example.com", "Their session", calendar);

  const response = await read();
  expect(response.status).toBe(200);
  expect(await response.json()).toEqual({
    calendars: [
      { subject: "Updated session", calendar: "Attached to Updated session" },
    ],
  });
});

test.each(["preview", "production"] as const)(
  "answers nothing in %s",
  async (appEnv) => {
    const response = await read({
      APP_ENV: appEnv,
      APP_URL: "https://openboard.example.com",
      EMAIL: { send: () => Promise.resolve({ messageId: "message-id" }) },
      EMAIL_FROM: "auth@alexlazar.dev",
      EMAIL_TRANSPORT: "cloudflare",
    });
    expect(response.status).toBe(404);
    expect(await response.text()).toBe("Not found");
  },
);

function read(settings: Partial<Environment> = {}) {
  // The test pool types its request and bindings more loosely than the Worker does.
  return worker.fetch(
    new Request(
      `https://localhost/api/dev/captured-calendar-mail?to=${encodeURIComponent(speaker)}`,
    ) as unknown as Parameters<typeof worker.fetch>[0],
    { ...(env as unknown as Environment), ...settings },
    {
      passThroughOnException: () => undefined,
      waitUntil: () => undefined,
    } as unknown as ExecutionContext,
  );
}
