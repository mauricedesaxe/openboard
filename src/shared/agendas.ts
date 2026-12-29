import { z } from "zod";

import { resolveEventLocalDateTime } from "./date-time";
import { eventInputSchema, roomIdSchema } from "./events";

export type AgendaItemId = string & { readonly __brand: "AgendaItemId" };
export type ProgramItemId = string & { readonly __brand: "ProgramItemId" };

export const agendaItemIdSchema = z
  .uuid()
  .transform((value) => value as AgendaItemId);
export const programItemIdSchema = z
  .uuid()
  .transform((value) => value as ProgramItemId);
export const agendaLocalDateTimeSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/);

export const invalidAgendaTimeRangeMessage = "End must be after start.";

export function isValidAgendaTimeRange(input: {
  startsAtLocal: string;
  endsAtLocal: string;
}): boolean {
  return input.endsAtLocal > input.startsAtLocal;
}

export type AgendaItemProblem =
  | "archived_room"
  | "archived_track"
  | "missing_room"
  | "missing_title"
  | "outside_event_dates"
  | "program_item_unavailable"
  | "time_order"
  | "time_repeated"
  | "time_skipped";

export const agendaItemProblemMessages: Record<AgendaItemProblem, string> = {
  archived_room: "Choose a room that is not archived.",
  archived_track: "Restore this session's track, or cancel the placement.",
  missing_room: "Choose a room.",
  missing_title: "Enter a title.",
  outside_event_dates:
    "Set the start and end within the event dates. The last day ends at 23:59.",
  program_item_unavailable:
    "This session is no longer accepted. Cancel the placement.",
  time_order: invalidAgendaTimeRangeMessage,
  time_repeated:
    "Choose times that occur once in the event timezone. The clock change repeats this hour.",
  time_skipped:
    "Choose times that exist in the event timezone. The clock change skips this hour.",
};

export type AgendaEventWindow = {
  startsOn: string;
  endsOn: string;
  timezone: string;
};

export type AgendaTimesResolution =
  | { ok: true; startsAt: string; endsAt: string }
  | {
      ok: false;
      problem: AgendaItemProblem;
      affects: Array<"start" | "end">;
    };

export function resolveAgendaTimes(
  input: { startsAtLocal: string; endsAtLocal: string },
  event: AgendaEventWindow,
): AgendaTimesResolution {
  if (!isValidAgendaTimeRange(input)) {
    return { ok: false, problem: "time_order", affects: ["start", "end"] };
  }
  const outside = (localDateTime: string) =>
    localDateTime.slice(0, 10) < event.startsOn ||
    localDateTime.slice(0, 10) > event.endsOn;
  const start = outside(input.startsAtLocal);
  const end = outside(input.endsAtLocal);
  if (start || end) {
    return timeProblem("outside_event_dates", { start, end });
  }
  const [startsAt, endsAt] = [input.startsAtLocal, input.endsAtLocal].map(
    (localDateTime) =>
      resolveEventLocalDateTime({ localDateTime, timezone: event.timezone }),
  );
  if (startsAt?.status === "ambiguous" || endsAt?.status === "ambiguous") {
    return timeProblem("time_repeated", {
      start: startsAt?.status === "ambiguous",
      end: endsAt?.status === "ambiguous",
    });
  }
  if (startsAt?.status !== "resolved" || endsAt?.status !== "resolved") {
    return timeProblem("time_skipped", {
      start: startsAt?.status !== "resolved",
      end: endsAt?.status !== "resolved",
    });
  }
  return { ok: true, startsAt: startsAt.iso, endsAt: endsAt.iso };
}

function timeProblem(
  problem: AgendaItemProblem,
  { start, end }: { start: boolean; end: boolean },
): AgendaTimesResolution {
  return {
    ok: false,
    problem,
    affects: [
      ...(start ? (["start"] as const) : []),
      ...(end ? (["end"] as const) : []),
    ],
  };
}

const agendaTimeRangeSchema = z
  .object({
    startsAtLocal: agendaLocalDateTimeSchema,
    endsAtLocal: agendaLocalDateTimeSchema,
  })
  .refine(isValidAgendaTimeRange, {
    message: invalidAgendaTimeRangeMessage,
    path: ["endsAtLocal"],
  });

const expectedItemRevisionSchema = z.number().int().positive();

export const placeProgramItemSchema = agendaTimeRangeSchema.safeExtend({
  slug: eventInputSchema.shape.slug,
  programItemId: programItemIdSchema,
  roomId: roomIdSchema.nullable(),
  /** Sent only by an Undo: the unplaced version it puts back. It also keeps a canceled session canceled. */
  expectedRevision: expectedItemRevisionSchema.optional(),
  /** Sent by every try of a drop: the unplaced version seen at the drop, or 0 when it was never placed. Older clients omit it. */
  seenRevision: z.number().int().nonnegative().optional(),
});

const serviceTitleSchema = z.string().trim().min(1).max(160);
const serviceScopeSchema = z.discriminatedUnion("type", [
  z.object({ type: z.literal("event") }),
  z.object({ type: z.literal("room"), roomId: roomIdSchema }),
]);

/** The editor checks drafts with the rules that the write procedures enforce. */
export const serviceBlockDraftSchema = agendaTimeRangeSchema.safeExtend({
  title: serviceTitleSchema,
  scope: serviceScopeSchema,
});
export const programPlacementDraftSchema = agendaTimeRangeSchema.safeExtend({
  roomId: roomIdSchema.nullable(),
});

export const placeServiceBlockSchema = serviceBlockDraftSchema.safeExtend({
  slug: eventInputSchema.shape.slug,
  /** Chosen once per new block and sent again by a retry, so a lost answer cannot add it twice. */
  agendaItemId: agendaItemIdSchema.optional(),
});

export const moveAgendaItemSchema = agendaTimeRangeSchema.safeExtend({
  slug: eventInputSchema.shape.slug,
  agendaItemId: agendaItemIdSchema,
  expectedRevision: expectedItemRevisionSchema,
  roomId: roomIdSchema.nullable(),
});

export const updateServiceBlockSchema = serviceBlockDraftSchema.safeExtend({
  slug: eventInputSchema.shape.slug,
  agendaItemId: agendaItemIdSchema,
  expectedRevision: expectedItemRevisionSchema,
});

export const agendaItemActionSchema = z.object({
  slug: eventInputSchema.shape.slug,
  agendaItemId: agendaItemIdSchema,
  expectedRevision: expectedItemRevisionSchema,
});

export const publishAgendaSchema = z.object({
  slug: eventInputSchema.shape.slug,
  expectedRevision: z.number().int().nonnegative(),
});

export type PlaceProgramItemInput = z.infer<typeof placeProgramItemSchema>;
export type PlaceServiceBlockInput = z.infer<typeof placeServiceBlockSchema>;
export type MoveAgendaItemInput = z.infer<typeof moveAgendaItemSchema>;
export type UpdateServiceBlockInput = z.infer<typeof updateServiceBlockSchema>;
export type AgendaItemActionInput = z.infer<typeof agendaItemActionSchema>;
export type PublishAgendaInput = z.infer<typeof publishAgendaSchema>;
