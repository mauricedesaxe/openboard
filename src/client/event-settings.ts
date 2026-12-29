import {
  isoToEventLocalDateTime,
  resolveEventLocalDateTime,
} from "../shared/date-time";
import {
  eventChangeStrandsDeadline,
  pastEventDateChange,
  type EventDates,
} from "../shared/event-dates";
import {
  eventSettingsInputSchema,
  type EventSettingsInput,
} from "../shared/events";
import { isSameTimezone, isSupportedTimezone } from "../shared/timezones";

import { formatEventValidationError } from "./event-format";

export type ProposalCall = { id: string; name: string; deadline: string };

/** Splits the event's calls by what the unsaved dates and zone do to their deadlines. */
export function callsAffectedBySettings(input: {
  calls: ProposalCall[];
  current: EventDates;
  proposed: EventDates;
  now: Date;
}): { stranded: ProposalCall[]; shownInNewZone: ProposalCall[] } {
  const { calls, current, proposed, now } = input;
  if (!proposed.endsOn || !isSupportedTimezone(proposed.timezone)) {
    return { stranded: [], shownInNewZone: [] };
  }
  const isStranded = ({ deadline }: ProposalCall) =>
    eventChangeStrandsDeadline({ current, proposed, deadline, now });
  return {
    stranded: calls.filter(isStranded),
    shownInNewZone: isSameTimezone(proposed.timezone, current.timezone)
      ? []
      : calls.filter(
          (call) => new Date(call.deadline) > now && !isStranded(call),
        ),
  };
}

export function repairedDeadlineValue(
  call: ProposalCall,
  repairs: Record<string, string>,
  timezone: string,
): string {
  return (
    repairs[call.id] ??
    isoToEventLocalDateTime({ instant: call.deadline, timezone })
  );
}

/** The typed deadline as an instant, or undefined while it cannot be saved. */
export function repairedDeadline(input: {
  current: EventDates;
  proposed: EventDates;
  localDateTime: string;
  now: Date;
}): string | undefined {
  const { current, proposed, localDateTime, now } = input;
  const resolution = resolveEventLocalDateTime({
    localDateTime,
    timezone: proposed.timezone,
  });
  if (
    resolution.status !== "resolved" ||
    new Date(resolution.iso) <= now ||
    eventChangeStrandsDeadline({
      current,
      proposed,
      deadline: resolution.iso,
      now,
    })
  ) {
    return undefined;
  }
  return resolution.iso;
}

/** Checks the whole form, so nothing is sent until dates and deadlines agree. */
export function settingsToSave(input: {
  current: EventDates;
  proposed: EventSettingsInput;
  stranded: ProposalCall[];
  repairs: Record<string, string>;
  now: Date;
}): { ok: true; value: EventSettingsInput } | { ok: false; problem: string } {
  const { current, proposed, stranded, repairs, now } = input;
  const cfpDeadlines: NonNullable<EventSettingsInput["cfpDeadlines"]> = [];
  for (const call of stranded) {
    const deadline = repairedDeadline({
      current,
      proposed,
      localDateTime: repairedDeadlineValue(call, repairs, proposed.timezone),
      now,
    });
    if (!deadline) {
      return {
        ok: false,
        problem: `Choose a deadline for “${call.name}” that is in the future and on or before the event end date.`,
      };
    }
    cfpDeadlines.push({
      cfpId: call.id,
      expectedDeadline: call.deadline,
      deadline,
    });
  }

  const parsed = eventSettingsInputSchema.safeParse(
    cfpDeadlines.length > 0 ? { ...proposed, cfpDeadlines } : proposed,
  );
  if (!parsed.success) {
    return {
      ok: false,
      problem: formatEventValidationError(parsed.error.issues[0]),
    };
  }
  const pastDate = pastEventDateChange({
    current,
    proposed: parsed.data,
    now,
  });
  if (pastDate) {
    return {
      ok: false,
      problem: formatEventValidationError({
        message: "Choose today or a future date.",
        path: [pastDate],
      }),
    };
  }
  return { ok: true, value: parsed.data };
}
