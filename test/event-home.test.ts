import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  callTrpc,
  createEvent,
  eventId,
  getResult,
  signIn,
  testEnvironment,
} from "./support";

const homeSchema = z.object({
  event: z.object({ slug: z.string() }),
  attention: z.array(z.object({ key: z.string() })),
  statuses: z.array(z.object({ key: z.string(), value: z.string() })),
});

describe("event Home", () => {
  // Intent: no deadline can be saved once the event is over, so Home must not ask
  // for a call to be created, opened or moved.
  test("asks nothing about the CFP after the event", async () => {
    const owner = await signIn("home-ended-owner@example.com");
    const slug = "home-ended-event";
    await createEvent(owner.cookie, slug);
    const event = await eventId(slug);
    const asksAboutCfp = async () =>
      (await readHome(owner.cookie, slug)).attention.some(
        ({ key }) => key === "cfp",
      );
    expect(await asksAboutCfp()).toBe(true);

    await testEnvironment.DB.prepare(
      "UPDATE events SET starts_on = '2020-02-01', ends_on = '2020-02-02' WHERE id = ?",
    )
      .bind(event)
      .run();
    const asked = { "no call": await asksAboutCfp() };
    for (const status of ["draft", "open"]) {
      await testEnvironment.DB.batch([
        testEnvironment.DB.prepare("DELETE FROM cfps WHERE event_id = ?").bind(
          event,
        ),
        testEnvironment.DB.prepare(
          `INSERT INTO cfps
           (id, event_id, name, deadline, status, formats_json,
            custom_fields_json, created_at, updated_at)
           VALUES (?, ?, 'Ended CFP', '2020-01-01T00:00:00Z', ?,
                   '["Talk"]', '[]', 0, 0)`,
        ).bind(crypto.randomUUID(), event, status),
      ]);
      Object.assign(asked, { [status]: await asksAboutCfp() });
    }
    expect(asked).toEqual({ "no call": false, draft: false, open: false });
  });

  // Intent: one owner holding two roles was counted as three people.
  test("counts each person once and keeps every role", async () => {
    const owner = await signIn("home-count-owner@example.com");
    const member = await signIn("home-count-member@example.com");
    const slug = "home-count-event";
    await createEvent(owner.cookie, slug);
    const event = await eventId(slug);
    const people = async () =>
      (await readHome(owner.cookie, slug)).statuses.find(
        ({ key }) => key === "team",
      )?.value;
    const roles = async () =>
      (
        await testEnvironment.DB.prepare(
          "SELECT user_id AS userId, role FROM event_roles WHERE event_id = ? ORDER BY role",
        )
          .bind(event)
          .all<{ userId: string; role: string }>()
      ).results;

    expect(await roles()).toEqual([
      { userId: owner.userId, role: "organizer" },
      { userId: owner.userId, role: "reviewer" },
    ]);
    expect(await people()).toBe("1 person");

    await testEnvironment.DB.batch(
      ["organizer", "reviewer"].map((role) =>
        testEnvironment.DB.prepare(
          `INSERT INTO event_roles
           (id, event_id, user_id, role, granted_by_user_id, created_at)
           VALUES (?, ?, ?, ?, ?, 0)`,
        ).bind(crypto.randomUUID(), event, member.userId, role, owner.userId),
      ),
    );
    expect(await people()).toBe("2 people");
    expect(await roles()).toHaveLength(4);
  });

  // Intent: an event at the address "new" opened the Create event page.
  test("reserves the create address without locking out an event already there", async () => {
    const owner = await signIn("home-reserved-owner@example.com");
    const details = {
      name: "New",
      slug: "new",
      startsOn: "2035-10-01",
      endsOn: "2035-10-03",
      timezone: "UTC",
    };
    expect(
      (await callTrpc("events.create", details, owner.cookie)).status,
    ).toBe(400);

    await createEvent(owner.cookie, "home-reserved-event");
    await testEnvironment.DB.prepare(
      "UPDATE events SET slug = 'new' WHERE slug = 'home-reserved-event'",
    ).run();

    expect((await readHome(owner.cookie, "new")).event.slug).toBe("new");
    expect(
      (
        await callTrpc(
          "events.updateSettings",
          { ...details, name: "Renamed", expectedRevision: 1 },
          owner.cookie,
        )
      ).status,
    ).toBe(200);
  });
});

async function readHome(cookie: string, slug: string) {
  const response = await callTrpc(
    "events.workspace",
    { slug },
    cookie,
    "query",
  );
  return getResult(response.body, homeSchema);
}
