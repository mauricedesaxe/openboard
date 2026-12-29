import {
  instantFallsAfterLocalDate,
  isoToEventLocalDateTime,
} from "./date-time";
import { isSameTimezone } from "./timezones";

const millisecondsPerDay = 86_400_000;

export type EventDates = {
  startsOn: string;
  endsOn: string;
  timezone: string;
};

/** Only a changed date must avoid the past, so a running or finished event stays editable. */
export function pastEventDateChange(input: {
  current: EventDates;
  proposed: EventDates;
  now: Date;
}): "startsOn" | "endsOn" | undefined {
  const { current, proposed } = input;
  const today = localDate(input.now.toISOString(), proposed.timezone);
  if (proposed.startsOn !== current.startsOn && proposed.startsOn < today) {
    return "startsOn";
  }
  if (proposed.endsOn !== current.endsOn && proposed.endsOn < today) {
    return "endsOn";
  }
  return undefined;
}

/**
 * Whether a date or zone change would leave a call open past the event's last day.
 * A call that already closed never blocks it. Nor does an existing mismatch, as long
 * as the edit leaves the last day and zone alone.
 */
export function eventChangeStrandsDeadline(input: {
  current: EventDates;
  proposed: EventDates;
  deadline: string;
  now: Date;
}): boolean {
  const { current, proposed, deadline, now } = input;
  if (
    proposed.endsOn === current.endsOn &&
    isSameTimezone(proposed.timezone, current.timezone)
  ) {
    return false;
  }
  return (
    new Date(deadline) > now &&
    instantFallsAfterLocalDate({
      instant: deadline,
      localDate: proposed.endsOn,
      timezone: proposed.timezone,
    })
  );
}

export type DeadlineCountdown =
  | { status: "passed" }
  | { status: "upcoming"; days: number; withinWeek: boolean };

/** Compares the exact cutoff first, then counts calendar days in the event zone. */
export function deadlineCountdown(input: {
  deadline: string;
  timezone: string;
  now: Date;
}): DeadlineCountdown {
  const remaining = Date.parse(input.deadline) - input.now.getTime();
  if (remaining <= 0) return { status: "passed" };
  const days =
    (Date.parse(localDate(input.deadline, input.timezone)) -
      Date.parse(localDate(input.now.toISOString(), input.timezone))) /
    millisecondsPerDay;
  return {
    status: "upcoming",
    days,
    withinWeek: remaining <= 7 * millisecondsPerDay,
  };
}

export function eventHasEnded(event: EventDates, now: Date): boolean {
  return localDate(now.toISOString(), event.timezone) > event.endsOn;
}

function localDate(instant: string, timezone: string): string {
  return isoToEventLocalDateTime({ instant, timezone }).slice(0, 10);
}
