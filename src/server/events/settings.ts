import { and, eq, inArray, not, notExists, or, sql } from "drizzle-orm";

import { instantFallsAfterLocalDate } from "../../shared/date-time";
import {
  eventChangeStrandsDeadline,
  pastEventDateChange,
} from "../../shared/event-dates";
import type { Event, EventSettingsInput, UserId } from "../../shared/events";
import { isSameTimezone } from "../../shared/timezones";
import type { Database } from "../database/client";
import { agendaItems, cfps, events } from "../database/schema";

import { findEventForOrganizer, findEventForUser } from "./repository";
import { eventIsAtRevision } from "./revision";

export const eventSettingsErrors = {
  agenda_conflict: {
    code: "CONFLICT",
    message:
      "Move agenda items inside the event dates before changing these settings. The timezone cannot change after agenda placement starts.",
  },
  deadline_after_event: {
    code: "BAD_REQUEST",
    message: "Choose a proposal deadline on or before the event end date.",
  },
  deadline_conflict: {
    code: "CONFLICT",
    message:
      "A proposal deadline falls after the event’s new last day. Change the deadline and the event dates together.",
  },
  deadline_passed: {
    code: "BAD_REQUEST",
    message: "Choose a proposal deadline in the future.",
  },
  end_in_past: {
    code: "BAD_REQUEST",
    message: "The new end date has already passed.",
  },
  revision_conflict: {
    code: "CONFLICT",
    message: "These event settings changed elsewhere. Reload and try again.",
  },
  start_in_past: {
    code: "BAD_REQUEST",
    message: "The new start date has already passed.",
  },
} as const;

type SettingsError = keyof typeof eventSettingsErrors;
type EventSettingsWriteResult =
  | { ok: true; value: Event }
  | { ok: false; error: SettingsError | "not_found" };
type Call = { id: string; deadline: string };
/** New deadlines by call id. */
type Repairs = Map<string, string>;

export async function updateEventSettings(
  database: Database,
  userId: UserId,
  input: EventSettingsInput,
): Promise<EventSettingsWriteResult> {
  const event = await findEventForOrganizer(database, userId, input.slug);
  if (!event) return { ok: false, error: "not_found" };
  if (event.revision !== input.expectedRevision) {
    return { ok: false, error: "revision_conflict" };
  }

  const now = new Date();
  const pastDate = pastEventDateChange({
    current: event,
    proposed: input,
    now,
  });
  if (pastDate) {
    return {
      ok: false,
      error: pastDate === "startsOn" ? "start_in_past" : "end_in_past",
    };
  }

  const calls = await database
    .select({ id: cfps.id, deadline: cfps.deadline })
    .from(cfps)
    .where(eq(cfps.eventId, event.id));
  const deadlineError = findDeadlineError(event, input, calls, now);
  if (deadlineError) return { ok: false, error: deadlineError };
  if (await agendaConflicts(database, event, input)) {
    return { ok: false, error: "agenda_conflict" };
  }

  if (!(await writeSettings(database, event, input, calls, now))) {
    return { ok: false, error: "revision_conflict" };
  }
  const value = await findEventForUser(database, userId, input.slug);
  return value ? { ok: true, value } : { ok: false, error: "not_found" };
}

function findDeadlineError(
  event: Event,
  input: EventSettingsInput,
  calls: Call[],
  now: Date,
): SettingsError | undefined {
  const repairs = input.cfpDeadlines ?? [];
  for (const { cfpId, deadline, expectedDeadline } of repairs) {
    const call = calls.find(({ id }) => id === cfpId);
    if (call?.deadline !== expectedDeadline) return "revision_conflict";
    if (new Date(deadline) <= now) return "deadline_passed";
    if (
      instantFallsAfterLocalDate({
        instant: deadline,
        localDate: input.endsOn,
        timezone: input.timezone,
      })
    ) {
      return "deadline_after_event";
    }
  }
  const stranded = calls.some(
    ({ id, deadline }) =>
      !repairs.some(({ cfpId }) => cfpId === id) &&
      eventChangeStrandsDeadline({
        current: event,
        proposed: input,
        deadline,
        now,
      }),
  );
  return stranded ? "deadline_conflict" : undefined;
}

async function agendaConflicts(
  database: Database,
  event: Event,
  input: EventSettingsInput,
): Promise<boolean> {
  const [conflict] = await database
    .select({ id: agendaItems.id })
    .from(agendaItems)
    .where(
      and(
        eq(agendaItems.eventId, event.id),
        eq(agendaItems.placed, true),
        or(
          sql`substr(${agendaItems.startsAtLocal}, 1, 10) < ${input.startsOn}`,
          sql`substr(${agendaItems.endsAtLocal}, 1, 10) > ${input.endsOn}`,
          isSameTimezone(input.timezone, event.timezone)
            ? undefined
            : sql`1 = 1`,
        ),
      ),
    )
    .limit(1);
  return conflict !== undefined;
}

/** Whether the settings, with any new deadlines, were saved over the state that was checked. */
async function writeSettings(
  database: Database,
  event: Event,
  input: EventSettingsInput,
  calls: Call[],
  now: Date,
): Promise<boolean> {
  const repairs: Repairs = new Map(
    input.cfpDeadlines?.map(({ cfpId, deadline }) => [cfpId, deadline]),
  );
  const repairedCalls = calls.map(({ id, deadline }) => ({
    id,
    deadline: repairs.get(id) ?? deadline,
  }));
  const updateEvent = database
    .update(events)
    .set({
      name: input.name,
      startsOn: input.startsOn,
      endsOn: input.endsOn,
      timezone: input.timezone,
      revision: sql`${events.revision} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(events.id, event.id),
        eq(events.revision, event.revision),
        callsAre(database, event, repairedCalls),
      ),
    );
  if (repairs.size === 0) return (await updateEvent).meta.changes > 0;

  // A batch only rolls back on an error, not on an update that matches nothing.
  // Both updates therefore test the same starting state: either both apply or
  // neither does.
  const [, updated] = await database.batch([
    database
      .update(cfps)
      .set({ deadline: repairedDeadline(repairs), updatedAt: now })
      .where(
        and(
          inArray(cfps.id, [...repairs.keys()]),
          eventIsAtRevision(database, event),
          callsAre(database, event, calls),
        ),
      ),
    updateEvent,
  ]);
  return updated.meta.changes > 0;
}

function repairedDeadline(repairs: Repairs) {
  const cases = [...repairs].map(
    ([id, deadline]) => sql`WHEN ${id} THEN ${deadline}`,
  );
  return sql`CASE ${cfps.id} ${sql.join(cases, sql` `)} END`;
}

/** Fails the write when a call was added or its deadline moved after the check. */
function callsAre(database: Database, event: Event, calls: Call[]) {
  const known = or(
    ...calls.map(({ id, deadline }) =>
      and(eq(cfps.id, id), eq(cfps.deadline, deadline)),
    ),
  );
  return notExists(
    database
      .select({ id: cfps.id })
      .from(cfps)
      .where(and(eq(cfps.eventId, event.id), known && not(known))),
  );
}
