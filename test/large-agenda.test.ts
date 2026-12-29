import ICAL from "ical.js";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import {
  publishedScheduleSchema,
  type PublishedSchedule,
} from "../src/shared/published-schedule";

import {
  count,
  createLargeEvent,
  expectNothingStored,
  mutate,
  proposalInput,
  queueDecisions,
  read,
  submit,
  type LargeEvent,
} from "./large-event";
import {
  callTrpc,
  changeAgendaItem,
  signIn,
  testEnvironment,
  workerFetch,
} from "./support";

// Intent: the combined QA report's finding that 101 agenda items published but
// could not be read, and that a published agenda that large refused correction.
const workingSchema = z.object({
  revision: z.number(),
  unplacedProgramItems: z.array(z.object({ id: z.string() })),
  items: z.array(z.object({ id: z.string(), title: z.string().nullable() })),
});
const publicationSchema = z.object({
  revision: z.number(),
  deliveryWork: z.number(),
});

describe("large agendas", () => {
  test("serves 100 and 101 blocks from every public output", async () => {
    const owner = await signIn("blocks-owner@example.com");
    const event = await createLargeEvent(owner.cookie, "large-blocks");
    const titles: string[] = [];
    for (const [index, size] of [100, 101].entries()) {
      while (titles.length < size) {
        const title = `Block ${titles.length + 1}`;
        await mutate(
          "agendas.placeService",
          {
            slug: event.slug,
            title,
            scope: {
              type: "room",
              roomId: slot(event, titles.length).roomId,
            },
            ...times(titles.length),
          },
          owner.cookie,
        );
        titles.push(title);
      }
      expect(await publish(event)).toEqual({
        revision: index + 1,
        deliveryWork: 0,
      });
      const { json, page, calendar } = await publicOutputs(event);
      expect(json.items.map(({ title }) => title).sort()).toEqual(
        [...titles].sort(),
      );
      expect(page).toEqual(json);
      expect(calendar.map(({ title }) => title)).toEqual(
        [...titles].sort((left, right) => left.localeCompare(right)),
      );
    }
  }, 60_000);

  test("publishes, corrects and restores 101 sessions without disturbing the other 100", async () => {
    const owner = await signIn("sessions-owner@example.com");
    const event = await createLargeEvent(owner.cookie, "large-sessions");
    await placeSessions(event, 101);

    for (const [table, positions] of [
      ["published_agenda_items", [0, 1, 50, 100]],
      ["published_agenda_speakers", [0, 100]],
      ["calendar_sync_states", [0, 100]],
      ["agenda_delivery_work", [0, 100]],
    ] as const) {
      for (const after of positions) {
        await expectNothingStored(table, after, () => tryPublish(event));
      }
    }

    expect(await publish(event)).toEqual({ revision: 1, deliveryWork: 101 });
    const first = await publicOutputs(event);
    expect(first.json.items).toHaveLength(101);
    expect(
      first.json.items.map((item) =>
        item.kind === "session"
          ? [item.title, item.speakers.map(({ displayName }) => displayName)]
          : [],
      ),
    ).toEqual(
      first.json.items.map(({ title }) => [
        title,
        [`Speaker large-sessions-${Number(title.slice(-3))}-1`],
      ]),
    );
    expect(new Set(first.calendar.map(({ uid }) => uid)).size).toBe(101);
    expect(first.page).toEqual(first.json);
    const firstSnapshot = await snapshots();

    const target = (await working(event)).items.find(
      ({ title }) => title === "Session 101",
    );
    const agendaItemId = target?.id ?? "";
    const input = { slug: event.slug, agendaItemId };
    const uid = first.calendar.find(
      ({ title }) => title === "Session 101",
    )?.uid;
    const unchanged = first.calendar.filter(
      ({ title }) => title !== "Session 101",
    );
    const corrections = [
      {
        procedure: "agendas.move",
        input: {
          ...input,
          roomId: event.roomIds[0],
          startsAtLocal: "2028-08-16T18:00",
          endsAtLocal: "2028-08-16T18:25",
        },
        action: "update",
        listed: true,
      },
      { procedure: "agendas.cancel", input, action: "cancel", listed: false },
      { procedure: "agendas.restore", input, action: "restore", listed: true },
      {
        procedure: "agendas.unplaceProgram",
        input,
        action: "cancel",
        listed: false,
      },
    ];
    for (const [index, correction] of corrections.entries()) {
      await changeAgendaItem(
        correction.procedure,
        correction.input,
        owner.cookie,
      );
      const revision = index + 2;
      expect(await publish(event), correction.procedure).toEqual({
        revision,
        deliveryWork: 1,
      });
      const { json, page, calendar } = await publicOutputs(event);
      expect(json.revision).toBe(revision);
      expect(page).toEqual(json);
      expect(calendar.filter(({ title }) => title !== "Session 101")).toEqual(
        unchanged,
      );
      expect(calendar.filter(({ title }) => title === "Session 101")).toEqual(
        correction.listed
          ? [{ title: "Session 101", uid, sequence: index + 1 }]
          : [],
      );
      const { results } = await testEnvironment.DB.prepare(
        "SELECT action, calendar_uid AS uid, calendar_sequence AS sequence, destination FROM agenda_delivery_work INNER JOIN agenda_publications ON agenda_publications.id = publication_id WHERE event_id = (SELECT id FROM events WHERE slug = ?) AND revision = ?",
      )
        .bind(event.slug, revision)
        .all();
      expect(results).toEqual([
        {
          action: correction.action,
          uid,
          sequence: index + 1,
          destination: "speaker-large-sessions-101-1@example.com",
        },
      ]);
    }
    expect(await snapshots(1)).toEqual(firstSnapshot);

    expect(await publish(event)).toEqual({ revision: 6, deliveryWork: 0 });
    expect(
      await count("SELECT COUNT(*) AS count FROM agenda_delivery_work"),
    ).toBe(105);
  }, 60_000);
});

function times(index: number) {
  const day = 14 + Math.floor(index / 72);
  const start = 8 * 60 + Math.floor((index % 72) / 4) * 30;
  const at = (minute: number) =>
    `2028-08-${day}T${String(Math.floor(minute / 60)).padStart(2, "0")}:${String(minute % 60).padStart(2, "0")}`;
  return { startsAtLocal: at(start), endsAtLocal: at(start + 25) };
}

function slot(event: LargeEvent, index: number) {
  return { roomId: event.roomIds[index % 4], ...times(index) };
}

async function placeSessions(event: LargeEvent, size: number) {
  const submissionIds: string[] = [];
  for (let number = 1; number <= size; number += 1) {
    submissionIds.push(
      await submit(event.ownerCookie, proposalInput(event, number)),
    );
  }
  const selections = await queueDecisions(
    event,
    submissionIds,
    () => "accept_queued",
  );
  await mutate(
    "decisions.publish",
    { slug: event.slug, selections },
    event.ownerCookie,
  );
  const { unplacedProgramItems } = await working(event);
  for (const [index, { id }] of unplacedProgramItems.entries()) {
    await mutate(
      "agendas.placeProgram",
      { slug: event.slug, programItemId: id, ...slot(event, index) },
      event.ownerCookie,
    );
  }
}

function working(event: LargeEvent) {
  return read(
    "agendas.working",
    { slug: event.slug },
    workingSchema,
    event.ownerCookie,
  );
}

async function tryPublish(event: LargeEvent) {
  const { revision } = await working(event);
  return callTrpc(
    "agendas.publish",
    { slug: event.slug, expectedRevision: revision },
    event.ownerCookie,
  );
}

async function publish(event: LargeEvent) {
  const { revision } = await working(event);
  return publicationSchema.parse(
    await mutate(
      "agendas.publish",
      { slug: event.slug, expectedRevision: revision },
      event.ownerCookie,
    ),
  );
}

async function publicOutputs(event: LargeEvent): Promise<{
  json: PublishedSchedule;
  page: PublishedSchedule;
  calendar: Array<{ title: string; uid: string; sequence: number }>;
}> {
  const base = `/api/v1/events/${event.slug}/schedule`;
  const [json, calendar] = await Promise.all([
    workerFetch(base),
    workerFetch(`${base}.ics`),
  ]);
  expect([json.status, calendar.status]).toEqual([200, 200]);
  const root = new ICAL.Component(
    z.array(z.unknown()).parse(ICAL.parse(await calendar.text())),
  );
  return {
    json: publishedScheduleSchema.parse(await json.json()),
    page: await read(
      "agendas.published",
      { slug: event.slug },
      publishedScheduleSchema,
    ),
    calendar: root
      .getAllSubcomponents("vevent")
      .map((component) => new ICAL.Event(component))
      .map(({ summary, uid, sequence }) => ({ title: summary, uid, sequence }))
      .sort((left, right) => left.title.localeCompare(right.title)),
  };
}

async function snapshots(revision = 1) {
  const items = `FROM published_agenda_items INNER JOIN agenda_publications ON agenda_publications.id = publication_id WHERE event_id = (SELECT id FROM events WHERE slug = 'large-sessions') AND revision = ${revision}`;
  const contents = await testEnvironment.DB.batch([
    testEnvironment.DB.prepare(
      `SELECT published_agenda_items.* ${items} ORDER BY 1`,
    ),
    testEnvironment.DB.prepare(
      `SELECT * FROM published_agenda_speakers WHERE published_agenda_item_id IN (SELECT published_agenda_items.id ${items}) ORDER BY 1`,
    ),
  ]);
  return contents.map(({ results }) => results);
}
