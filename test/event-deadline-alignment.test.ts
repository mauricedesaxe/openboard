import { describe, expect, test } from "vitest";
import { z } from "zod";

import { saveAndOpenCfp, updateDraftCfp } from "../src/server/cfps/repository";
import { createDatabase, type Database } from "../src/server/database/client";
import { updateEventSettings } from "../src/server/events/settings";
import { cfpSchema } from "../src/shared/cfps";
import type { UserId } from "../src/shared/events";

import { callTrpc, getResult, signIn, testEnvironment } from "./support";

const hour = 3_600_000;
const day = 24 * hour;
const januaryOffsets = [
  { timezone: "America/Los_Angeles", hours: -8 },
  { timezone: "UTC", hours: 0 },
  { timezone: "Asia/Kolkata", hours: 5.5 },
  { timezone: "Pacific/Kiritimati", hours: 14 },
];

const stored = {
  name: "Aligned event",
  startsOn: "2035-01-10",
  endsOn: "2035-01-12",
  timezone: "America/Los_Angeles",
};
let owners = 0;
const closedDeadline = "2020-01-01T00:00:00.000Z";

// Intent: an event could be moved before its open call's deadline, which left
// proposals open after the event.
describe("event dates and the proposal deadline", () => {
  test("never leaves a call open past a changed last day, and a refused edit changes nothing", async () => {
    const { cfpId, owner, slug } = await setUpCall("alignment-grid");
    const wrong: string[] = [];
    let cases = 0;
    let accepted = 0;

    for (const { timezone, hours } of januaryOffsets) {
      for (const endsOn of ["2035-01-11", "2035-01-12", "2035-01-13"]) {
        // The first instant after that day, from the typed offset.
        const end = Date.parse(endsOn) + day - hours * hour;
        const datesChanged =
          endsOn !== stored.endsOn || timezone !== stored.timezone;
        for (const before of [
          closedDeadline,
          iso(end - 60_000),
          iso(end),
          iso(end + 30 * day),
        ]) {
          for (const repair of [
            undefined,
            iso(end - 60_000),
            iso(end),
            closedDeadline,
          ]) {
            await reset(slug, cfpId, before);
            const response = await callTrpc(
              "events.updateSettings",
              {
                ...stored,
                slug,
                endsOn,
                timezone,
                expectedRevision: 1,
                cfpDeadlines: repair && [
                  { cfpId, expectedDeadline: before, deadline: repair },
                ],
              },
              owner.cookie,
            );
            const fits = (deadline: string) => Date.parse(deadline) < end;
            const shouldSave = repair
              ? repair !== closedDeadline && fits(repair)
              : !datesChanged || before === closedDeadline || fits(before);
            const expected = shouldSave
              ? { endsOn, timezone, revision: 2, deadline: repair ?? before }
              : {
                  endsOn: stored.endsOn,
                  timezone: stored.timezone,
                  revision: 1,
                  deadline: before,
                };
            const actual = await readState(slug);
            cases += 1;
            if (shouldSave) accepted += 1;
            if (
              (response.status === 200) !== shouldSave ||
              JSON.stringify(actual) !== JSON.stringify(expected)
            ) {
              wrong.push(
                `${timezone} ${endsOn} before ${before} repair ${repair}: ${response.status} ${JSON.stringify(actual)}`,
              );
            }
          }
        }
      }
    }

    expect(cases).toBe(4 * 3 * 4 * 4);
    expect(accepted).toBeGreaterThan(0);
    expect(accepted).toBeLessThan(cases);
    expect(wrong).toEqual([]);
  }, 60_000);

  test("lets a call with an already misaligned deadline be renamed but not moved later", async () => {
    const { cfpId, owner, slug } = await setUpCall("alignment-rename");
    const misaligned = "2035-02-01T12:00:00.000Z";
    await reset(slug, cfpId, misaligned);
    const save = (name: string, deadline: string) =>
      callTrpc(
        "cfps.updateDraft",
        { slug, cfpId, ...callDefinition(misaligned, { name, deadline }) },
        owner.cookie,
      );

    expect((await save("Renamed call", misaligned)).status).toBe(200);
    expect((await save("Later call", "2035-02-02T12:00:00.000Z")).status).toBe(
      400,
    );
    expect(
      await testEnvironment.DB.prepare(
        "SELECT name, deadline FROM cfps WHERE id = ?",
      )
        .bind(cfpId)
        .first(),
    ).toEqual({ name: "Renamed call", deadline: misaligned });
  });

  // Intent: an older zone name must be replaceable without moving the agenda.
  test("lets only placed agenda items hold the zone, not its spelling", async () => {
    const { owner, slug } = await setUpCall("alignment-agenda");
    await testEnvironment.DB.prepare(
      "UPDATE events SET timezone = 'Asia/Calcutta' WHERE slug = ?",
    )
      .bind(slug)
      .run();
    await testEnvironment.DB.prepare(
      `INSERT INTO agenda_items
       (id, agenda_id, event_id, kind, service_scope, service_title,
        starts_at_local, ends_at_local, created_at, updated_at)
       SELECT ?, agendas.id, events.id, 'service', 'event', 'Lunch',
              '2035-01-10T12:00', '2035-01-10T13:00', 0, 0
       FROM events INNER JOIN agendas ON agendas.event_id = events.id
       WHERE events.slug = ?`,
    )
      .bind(crypto.randomUUID(), slug)
      .run();
    const save = async (timezone: string, expectedRevision: number) =>
      (
        await callTrpc(
          "events.updateSettings",
          { ...stored, slug, timezone, expectedRevision },
          owner.cookie,
        )
      ).status;

    expect(await save("Asia/Colombo", 1)).toBe(409);
    expect(await save("Asia/Kolkata", 1)).toBe(200);
    await testEnvironment.DB.prepare(
      "UPDATE agenda_items SET placed = 0 WHERE event_id = (SELECT id FROM events WHERE slug = ?)",
    )
      .bind(slug)
      .run();
    expect(await save("Asia/Colombo", 2)).toBe(200);
  });

  test("only an organizer of the event can repair its own calls", async () => {
    const { cfpId, owner, slug } = await setUpCall("alignment-access");
    const other = await setUpCall("alignment-other");
    const reviewer = await signIn(
      "alignment-reviewer@example.com",
      "198.51.100.200",
    );
    await testEnvironment.DB.prepare(
      `INSERT INTO event_roles
       (id, event_id, user_id, role, granted_by_user_id, created_at)
       SELECT ?, id, ?, 'reviewer', ?, ? FROM events WHERE slug = ?`,
    )
      .bind(
        crypto.randomUUID(),
        reviewer.userId,
        owner.userId,
        Date.now(),
        slug,
      )
      .run();
    const before = await readState(slug);
    const otherBefore = await readState(other.slug);
    const repair = (id: string, cookie?: string) =>
      callTrpc(
        "events.updateSettings",
        {
          ...stored,
          slug,
          expectedRevision: 1,
          cfpDeadlines: [
            {
              cfpId: id,
              expectedDeadline: before.deadline,
              deadline: "2035-01-05T12:00:00.000Z",
            },
          ],
        },
        cookie,
      );

    expect((await repair(cfpId)).status).toBe(401);
    expect((await repair(cfpId, reviewer.cookie)).status).toBe(404);
    expect((await repair(cfpId, other.owner.cookie)).status).toBe(404);
    expect((await repair(other.cfpId, owner.cookie)).status).toBe(409);
    expect(await readState(slug)).toEqual(before);
    expect(await readState(other.slug)).toEqual(otherBefore);
  });

  test("a deadline moved during a settings save refuses the save", async () => {
    const { cfpId, owner, slug } = await setUpCall("alignment-race-event");
    const later = "2035-01-12T20:00:00.000Z";
    const result = await updateEventSettings(
      databaseWithCompetingEdit(() => setDeadline(cfpId, later)),
      owner.userId,
      { ...stored, slug, endsOn: "2035-01-11", expectedRevision: 1 },
    );

    expect(result).toEqual({ ok: false, error: "revision_conflict" });
    expect(await readState(slug)).toEqual({
      endsOn: stored.endsOn,
      timezone: stored.timezone,
      revision: 1,
      deadline: later,
    });
  });

  test("a settings change during a joint repair leaves the deadline alone", async () => {
    const { cfpId, deadline, owner, slug } = await setUpCall(
      "alignment-race-repair",
    );
    const result = await updateEventSettings(
      databaseWithCompetingEdit(() => moveEvent(slug, "2035-01-14")),
      owner.userId,
      {
        ...stored,
        slug,
        endsOn: "2035-01-11",
        expectedRevision: 1,
        cfpDeadlines: [
          {
            cfpId,
            expectedDeadline: deadline,
            deadline: "2035-01-05T12:00:00.000Z",
          },
        ],
      },
    );

    expect(result).toEqual({ ok: false, error: "revision_conflict" });
    expect(await readState(slug)).toEqual({
      endsOn: "2035-01-14",
      timezone: stored.timezone,
      revision: 2,
      deadline,
    });
  });

  test.each([
    ["saving", updateDraftCfp],
    ["opening", saveAndOpenCfp],
  ])(
    "an event shortened while %s a call refuses the call",
    async (verb, save) => {
      const { cfpId, deadline, owner, slug } = await setUpCall(
        `alignment-race-${verb}`,
        "draft",
      );
      const result = await save(
        databaseWithCompetingEdit(() => moveEvent(slug, "2035-01-11")),
        owner.userId,
        slug,
        cfpId,
        callDefinition(deadline, { deadline: "2035-01-12T20:00:00.000Z" }),
      );

      expect(result).toEqual({ ok: false, error: "cfp_changed" });
      expect((await readState(slug)).deadline).toBe(deadline);
    },
  );
});

function iso(instant: number): string {
  return new Date(instant).toISOString();
}

function callDefinition(
  expectedDeadline: string,
  changes: { name?: string; deadline: string },
) {
  return {
    name: "Aligned call",
    formats: ["Talk"],
    customFields: [],
    expectedDeadline,
    ...changes,
  };
}

async function setUpCall(slug: string, status: "draft" | "open" = "open") {
  // An address each: sign-in limits requests per address.
  owners += 1;
  const signedIn = await signIn(
    `${slug}-owner@example.com`,
    `198.51.100.${owners}`,
  );
  // signIn read this id from the user table, which is what the brand marks.
  const owner = { ...signedIn, userId: signedIn.userId as UserId };
  const created = await callTrpc(
    "events.create",
    { ...stored, slug },
    owner.cookie,
  );
  expect(created.status).toBe(200);
  const track = await callTrpc(
    "tracks.create",
    { slug, name: "Web" },
    owner.cookie,
  );
  expect(track.status).toBe(200);
  const deadline = "2035-01-08T12:00:00.000Z";
  const { id: cfpId } = getResult(
    (
      await callTrpc(
        "cfps.createDraft",
        {
          slug,
          name: "Aligned call",
          deadline,
          formats: ["Talk"],
          customFields: [],
        },
        owner.cookie,
      )
    ).body,
    z.object({ id: cfpSchema.shape.id }),
  );
  await testEnvironment.DB.prepare("UPDATE cfps SET status = ? WHERE id = ?")
    .bind(status, cfpId)
    .run();
  return { cfpId, deadline, owner, slug };
}

async function setDeadline(cfpId: string, deadline: string) {
  await testEnvironment.DB.prepare("UPDATE cfps SET deadline = ? WHERE id = ?")
    .bind(deadline, cfpId)
    .run();
}

async function moveEvent(slug: string, endsOn: string) {
  await testEnvironment.DB.prepare(
    "UPDATE events SET ends_on = ?, revision = revision + 1 WHERE slug = ?",
  )
    .bind(endsOn, slug)
    .run();
}

async function reset(slug: string, cfpId: string, deadline: string) {
  await testEnvironment.DB.prepare(
    "UPDATE events SET ends_on = ?, timezone = ?, revision = 1 WHERE slug = ?",
  )
    .bind(stored.endsOn, stored.timezone, slug)
    .run();
  await setDeadline(cfpId, deadline);
}

async function readState(slug: string) {
  const row = await testEnvironment.DB.prepare(
    `SELECT events.ends_on AS endsOn, events.timezone, events.revision,
            cfps.deadline
     FROM events INNER JOIN cfps ON cfps.event_id = events.id
     WHERE events.slug = ?`,
  )
    .bind(slug)
    .first();
  return z
    .object({
      endsOn: z.string(),
      timezone: z.string(),
      revision: z.number(),
      deadline: z.string(),
    })
    .parse(row);
}

/** Runs another person's edit after the code has read and before it writes. */
function databaseWithCompetingEdit(edit: () => Promise<void>): Database {
  const { DB } = testEnvironment;
  let pending = true;
  const competeOnce = async () => {
    if (!pending) return;
    pending = false;
    await edit();
  };
  const originals = new WeakMap<object, D1PreparedStatement>();
  const wrap = (statement: D1PreparedStatement): D1PreparedStatement => {
    // drizzle calls only bind and run on the statement of an update.
    const wrapped = {
      bind: (...values: unknown[]) => wrap(statement.bind(...values)),
      run: async () => {
        await competeOnce();
        return statement.run();
      },
    } as unknown as D1PreparedStatement;
    originals.set(wrapped, statement);
    return wrapped;
  };
  // drizzle calls only prepare and batch on the binding.
  return createDatabase({
    prepare: (query: string) =>
      /^update/i.test(query) ? wrap(DB.prepare(query)) : DB.prepare(query),
    batch: async (statements: D1PreparedStatement[]) => {
      await competeOnce();
      return DB.batch(
        statements.map((statement) => originals.get(statement) ?? statement),
      );
    },
  } as unknown as D1Database);
}
