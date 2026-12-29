import { beforeAll, describe, expect, test } from "vitest";
import { z } from "zod";

import { seedAcceptedSession } from "./agenda-fixtures";
import { callTrpc, getResult, signIn, testEnvironment } from "./support";

// Intent: the agenda QA repairs - stale edits are refused, impossible details are
// refused when saved, and older impossible items are named for repair.

const slug = "agenda-edit-versions-2028";
const placedSchema = z.object({ id: z.string(), revision: z.number() });
const workingSchema = z.object({
  revision: z.number(),
  items: z.array(
    z.looseObject({
      id: z.string(),
      revision: z.number(),
      canceled: z.boolean(),
      problems: z.array(z.string()),
    }),
  ),
});
type Placed = z.infer<typeof placedSchema>;

let owner = { cookie: "", userId: "" };
let cookie = "";
let roomId = "";

beforeAll(async () => {
  owner = await signIn("agenda-edit-versions@example.com");
  cookie = owner.cookie;
  await create("events.create", {
    name: "Clock change conference",
    slug,
    // Berlin repeats 02:00-03:00 on 2028-10-29 and skips it on 2028-03-26.
    startsOn: "2028-10-28",
    endsOn: "2028-10-29",
    timezone: "Europe/Berlin",
  });
  const room = await create("rooms.create", { slug, name: "Main hall" });
  roomId = room.id;
});

describe("versions of an agenda item", () => {
  const day = "2028-10-28";
  const operations = {
    move: (item: Placed) => ({
      procedure: "agendas.move",
      input: {
        ...target(item),
        roomId,
        startsAtLocal: `${day}T11:00`,
        endsAtLocal: `${day}T12:00`,
      },
    }),
    update: (item: Placed) => ({
      procedure: "agendas.updateService",
      input: {
        ...target(item),
        title: "Renamed break",
        scope: { type: "event" },
        startsAtLocal: `${day}T13:00`,
        endsAtLocal: `${day}T14:00`,
      },
    }),
    remove: (item: Placed) => ({
      procedure: "agendas.removeService",
      input: target(item),
    }),
    cancel: (item: Placed) => ({
      procedure: "agendas.cancel",
      input: target(item),
    }),
    restore: (item: Placed) => ({
      procedure: "agendas.restore",
      input: target(item),
    }),
    unplace: (item: Placed) => ({
      procedure: "agendas.unplaceProgram",
      input: target(item),
    }),
  };
  type Operation = keyof typeof operations;
  const starts: Array<{
    state: string;
    create: () => Promise<Placed>;
    operations: Operation[];
  }> = [
    {
      state: "service block",
      create: () => placeBreak("Break", roomId),
      operations: ["move", "update", "remove"],
    },
    {
      state: "session",
      create: placeSession,
      operations: ["move", "cancel", "unplace"],
    },
    {
      state: "canceled session",
      create: async () => {
        const session = await placeSession();
        const canceled = await callTrpc(
          "agendas.cancel",
          target(session),
          cookie,
        );
        return {
          id: session.id,
          ...getResult(canceled.body, z.object({ revision: z.number() })),
        };
      },
      operations: ["move", "restore", "unplace"],
    },
  ];
  const cases = starts.flatMap((start) =>
    start.operations.flatMap((first) =>
      start.operations.map((second) => ({ ...start, first, second })),
    ),
  );

  test.each(cases)(
    "$state: $second from the version before $first changes nothing",
    async ({ create: createItem, first, second }) => {
      const item = await createItem();
      expect(await status(operations[first](item))).toBe(200);
      const afterFirst = await working();

      const stale = await status(operations[second](item));

      // Asking twice for the state an item already has stays a harmless success.
      const repeats =
        first === second && (first === "cancel" || first === "restore");
      const gone = first === "remove" || first === "unplace";
      const refused = gone ? 404 : 409;
      expect(stale).toBe(repeats ? 200 : refused);
      expect(await working()).toEqual(afterFirst);
    },
  );

  test("a repeated cancel is refused once the session also moved", async () => {
    const session = await placeSession();
    expect(await status(operations.cancel(session))).toBe(200);
    const canceled = { ...session, revision: session.revision + 1 };
    expect(await status(operations.move(canceled))).toBe(200);

    expect(await status(operations.cancel(session))).toBe(409);
  });

  test("a repeated cancel or restore reports that it changed nothing", async () => {
    const session = await placeSession();
    const changed = async (name: "cancel" | "restore", item: Placed) => {
      const { procedure, input } = operations[name](item);
      return getResult(
        (await callTrpc(procedure, input, cookie)).body,
        z.object({ changed: z.boolean() }),
      ).changed;
    };
    expect(await changed("cancel", session)).toBe(true);
    expect(await changed("cancel", session)).toBe(false);
    const canceled = { ...session, revision: session.revision + 1 };
    expect(await changed("restore", canceled)).toBe(true);
    expect(await changed("restore", canceled)).toBe(false);
  });

  test("an Undo puts a session back only while it is as that Undo left it", async () => {
    const session = await placeSession();
    const programItemId = await programItemOf(session.id);
    const unplace = async (item: Placed) =>
      getResult(
        (await callTrpc("agendas.unplaceProgram", target(item), cookie)).body,
        z.object({ revision: z.number() }),
      ).revision;
    const putBack = (expectedRevision: number) =>
      callTrpc(
        "agendas.placeProgram",
        {
          slug,
          programItemId,
          roomId,
          startsAtLocal: `${day}T09:00`,
          endsAtLocal: `${day}T10:00`,
          expectedRevision,
        },
        cookie,
      );
    const mine = await unplace(session);
    const theirs = getResult((await putBack(mine)).body, placedSchema);
    const newest = await unplace(theirs);

    expect((await putBack(mine)).status).toBe(409);
    expect(await workingItem(session.id)).toBeUndefined();
    expect((await putBack(newest)).status).toBe(200);
  });

  test("a new placement of a session that was returned while canceled is active", async () => {
    const session = await placeSession();
    const programItemId = await programItemOf(session.id);
    expect(await status(operations.cancel(session))).toBe(200);
    const canceled = { ...session, revision: session.revision + 1 };
    expect(await status(operations.unplace(canceled))).toBe(200);

    const placement = {
      slug,
      programItemId,
      roomId,
      startsAtLocal: `${day}T09:00`,
      endsAtLocal: `${day}T10:00`,
    };
    expect(
      await status({ procedure: "agendas.placeProgram", input: placement }),
    ).toBe(200);

    expect((await workingItem(session.id))?.canceled).toBe(false);
  });

  test("a block sent again after a lost answer is added once and keeps later changes", async () => {
    const block = {
      slug,
      agendaItemId: crypto.randomUUID(),
      title: "Welcome coffee",
      scope: { type: "event" },
      startsAtLocal: `${day}T08:00`,
      endsAtLocal: `${day}T09:00`,
    };
    const send = () => callTrpc("agendas.placeService", block, cookie);
    const answers = await Promise.all([send(), send()]);
    const created = answers.map(({ body }) => getResult(body, placedSchema));
    expect(created).toEqual([
      { id: block.agendaItemId, revision: 1 },
      { id: block.agendaItemId, revision: 1 },
    ]);
    const [first] = created;
    if (!first) throw new Error("The block was not added.");
    expect(await status(operations.update(first))).toBe(200);
    const edited = await working();

    const again = getResult((await send()).body, placedSchema);

    expect(await working()).toEqual(edited);
    // An Undo of the repeat must not delete the newer title.
    expect(await status(operations.remove(again))).toBe(409);
  });

  test("a block deleted after its lost answer is not added again", async () => {
    const block = {
      slug,
      agendaItemId: crypto.randomUUID(),
      title: "Welcome tea",
      scope: { type: "event" },
      startsAtLocal: `${day}T08:00`,
      endsAtLocal: `${day}T09:00`,
    };
    const send = () => callTrpc("agendas.placeService", block, cookie);
    const added = getResult((await send()).body, placedSchema);
    expect(await status(operations.remove(added))).toBe(200);
    const deleted = await working();

    const again = await send();

    expect(again.status).toBe(409);
    expect(JSON.stringify(again.body)).toContain("added and then deleted");
    for (const stale of [
      operations.update(added),
      operations.move(added),
      operations.remove(added),
    ]) {
      expect(await status(stale)).toBe(404);
    }
    expect(await working()).toEqual(deleted);
  });

  test("a new block cannot take the id of another event's block", async () => {
    const other = "agenda-other-owner-2028";
    const theirs = await placeBreak("Their break", null);
    const cookieOfOther = (await signIn("agenda-other-owner@example.com"))
      .cookie;
    await callTrpc(
      "events.create",
      {
        name: "Another conference",
        slug: other,
        startsOn: day,
        endsOn: day,
        timezone: "UTC",
      },
      cookieOfOther,
    );
    const before = await working();
    const refusal = await callTrpc(
      "agendas.placeService",
      {
        slug: other,
        agendaItemId: theirs.id,
        title: "Taken",
        scope: { type: "event" },
        startsAtLocal: `${day}T08:00`,
        endsAtLocal: `${day}T09:00`,
      },
      cookieOfOther,
    );
    expect(refusal.status).toBe(409);
    expect(JSON.stringify(refusal.body)).toContain("belongs to this event");
    expect(await working()).toEqual(before);
  });

  test("only one of two simultaneous moves is stored", async () => {
    const item = await placeBreak("Contested break", roomId);
    const moves = ["15:00", "16:00"].map((start) => ({
      procedure: "agendas.move",
      input: {
        ...target(item),
        roomId,
        startsAtLocal: `${day}T${start}`,
        endsAtLocal: `${day}T17:00`,
      },
    }));

    const statuses = await Promise.all(moves.map(status));

    expect([...statuses].sort()).toEqual([200, 409]);
    const winner = moves[statuses.indexOf(200)];
    expect(await workingItem(item.id)).toMatchObject({
      startsAtLocal: winner?.input.startsAtLocal,
      revision: item.revision + 1,
    });
  });
});

describe("details an agenda item cannot have", () => {
  const refused = [
    {
      detail: "before the event",
      times: ["2028-10-27T23:00", "2028-10-28T01:00"],
      message: "within the event dates",
    },
    {
      detail: "past the last day",
      times: ["2028-10-29T23:00", "2028-10-30T00:00"],
      message: "within the event dates",
    },
    {
      detail: "in the repeated clock-change hour",
      times: ["2028-10-29T02:30", "2028-10-29T04:00"],
      message: "repeats this hour",
    },
  ] as const;

  test.each(refused)(
    "refuses a time $detail in every write and keeps the item",
    async ({ times: [startsAtLocal, endsAtLocal], message }) => {
      const item = await placeBreak("Steady break", null);
      const before = await working();
      const times = { startsAtLocal, endsAtLocal };
      const scope = { type: "event" };
      for (const attempt of [
        {
          procedure: "agendas.placeService",
          input: { slug, title: "New", scope, ...times },
        },
        {
          procedure: "agendas.move",
          input: { ...target(item), roomId: null, ...times },
        },
        {
          procedure: "agendas.updateService",
          input: { ...target(item), title: "New", scope, ...times },
        },
      ]) {
        const response = await callTrpc(
          attempt.procedure,
          attempt.input,
          cookie,
        );
        expect(response.status, attempt.procedure).toBe(400);
        expect(JSON.stringify(response.body)).toContain(message);
      }
      expect(await working()).toEqual(before);
    },
  );

  test("refuses the hour a spring clock change skips", async () => {
    const springSlug = "agenda-spring-2028";
    await create("events.create", {
      name: "Spring conference",
      slug: springSlug,
      startsOn: "2028-03-25",
      endsOn: "2028-03-26",
      timezone: "Europe/Berlin",
    });
    const response = await callTrpc(
      "agendas.placeService",
      {
        slug: springSlug,
        title: "Lost hour",
        scope: { type: "event" },
        startsAtLocal: "2028-03-26T02:30",
        endsAtLocal: "2028-03-26T04:00",
      },
      cookie,
    );
    expect(response.status).toBe(400);
    expect(JSON.stringify(response.body)).toContain("skips this hour");
  });

  test("names each older impossible item, canceled ones too, until it is repaired", async () => {
    const block = await placeBreak("Stranded lunch", null);
    const session = await placeSession();
    await callTrpc("agendas.cancel", target(session), cookie);
    // Rows saved before these checks existed can still hold a date outside the event.
    await testEnvironment.DB.prepare(
      "UPDATE agenda_items SET starts_at_local = '2028-11-05T09:00', ends_at_local = '2028-11-05T10:00' WHERE id IN (?, ?)",
    )
      .bind(block.id, session.id)
      .run();

    for (const id of [block.id, session.id]) {
      expect((await workingItem(id))?.problems).toEqual([
        "outside_event_dates",
      ]);
    }
    const refusal = await publish();
    expect(refusal.status).toBe(400);
    expect(JSON.stringify(refusal.body)).toMatch(
      /“(Stranded lunch|Versioned session \d+)”: Set the start and end within the event dates/,
    );

    for (const id of [block.id, session.id]) {
      const item = await workingItem(id);
      expect(
        await status({
          procedure: "agendas.move",
          input: {
            slug,
            agendaItemId: id,
            expectedRevision: item?.revision,
            roomId: null,
            startsAtLocal: "2028-10-28T18:00",
            endsAtLocal: "2028-10-28T19:00",
          },
        }),
      ).toBe(200);
      expect((await workingItem(id))?.problems).toEqual([]);
    }
  });
});

function target(item: Placed) {
  return { slug, agendaItemId: item.id, expectedRevision: item.revision };
}

async function create(procedure: string, input: unknown) {
  return getResult(
    (await callTrpc(procedure, input, cookie)).body,
    z.object({ id: z.string() }),
  );
}

async function placeBreak(title: string, room: string | null): Promise<Placed> {
  return getResult(
    (
      await callTrpc(
        "agendas.placeService",
        {
          slug,
          title,
          scope: room ? { type: "room", roomId: room } : { type: "event" },
          startsAtLocal: "2028-10-28T09:00",
          endsAtLocal: "2028-10-28T10:00",
        },
        cookie,
      )
    ).body,
    placedSchema,
  );
}

let sessions = 0;
async function placeSession(): Promise<Placed> {
  sessions += 1;
  const programItemId = await seedAcceptedSession(
    { slug, ...owner },
    `Versioned session ${sessions}`,
  );
  return getResult(
    (
      await callTrpc(
        "agendas.placeProgram",
        {
          slug,
          programItemId,
          roomId,
          startsAtLocal: "2028-10-28T09:00",
          endsAtLocal: "2028-10-28T10:00",
        },
        cookie,
      )
    ).body,
    placedSchema,
  );
}

async function working() {
  return getResult(
    (await callTrpc("agendas.working", { slug }, cookie, "query")).body,
    workingSchema,
  );
}

async function workingItem(id: string) {
  return (await working()).items.find((item) => item.id === id);
}

async function programItemOf(agendaItemId: string) {
  const row = await testEnvironment.DB.prepare(
    "SELECT program_item_id AS id FROM agenda_items WHERE id = ?",
  )
    .bind(agendaItemId)
    .first<{ id: string }>();
  if (!row) throw new Error("The session was not placed.");
  return row.id;
}

async function status(call: { procedure: string; input: unknown }) {
  return (await callTrpc(call.procedure, call.input, cookie)).status;
}

async function publish() {
  const { revision } = await working();
  return callTrpc(
    "agendas.publish",
    { slug, expectedRevision: revision },
    cookie,
  );
}
