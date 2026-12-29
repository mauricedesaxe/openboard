import { describe, expect, test } from "vitest";

import {
  deadlineCountdown,
  eventHasEnded,
  pastEventDateChange,
} from "../src/shared/event-dates";

const minute = 60_000;
const hour = 60 * minute;
const day = 24 * hour;

// January offsets, typed so the expected day does not come from the code's own
// timezone conversion.
const januaryOffsetHours = {
  "Etc/GMT+12": -12,
  "America/Los_Angeles": -8,
  UTC: 0,
  "Europe/Kyiv": 2,
  "Asia/Kolkata": 5.5,
  "Pacific/Kiritimati": 14,
};

// Intent: Home said a closed call "closes in 0 days" and counted days on the
// UTC calendar for a Los Angeles event.
describe("proposal deadline countdown", () => {
  test("closes at the exact cutoff and counts days in the event zone", () => {
    const wrong: string[] = [];
    let cases = 0;
    for (const [timezone, offset] of Object.entries(januaryOffsetHours)) {
      const localDay = (instant: number) =>
        Math.floor((instant + offset * hour) / day);
      for (const localMinute of [0, 1, 12 * 60, 23 * 60 + 59]) {
        const deadline =
          Date.UTC(2027, 0, 15) - offset * hour + localMinute * minute;
        const moments = [-1, 0, 1, -minute, minute];
        for (let hours = -9 * 24; hours <= 24; hours += 1) {
          moments.push(hours * hour);
        }
        for (const distance of moments) {
          const now = deadline + distance;
          const expected =
            now >= deadline
              ? { status: "passed" }
              : {
                  status: "upcoming",
                  days: localDay(deadline) - localDay(now),
                  withinWeek: -distance <= 7 * day,
                };
          const actual = deadlineCountdown({
            deadline: new Date(deadline).toISOString(),
            timezone,
            now: new Date(now),
          });
          cases += 1;
          if (JSON.stringify(actual) !== JSON.stringify(expected)) {
            wrong.push(`${timezone} ${localMinute} ${distance}`);
          }
        }
      }
    }
    expect(cases).toBe(6 * 4 * 246);
    expect(wrong).toEqual([]);
  });

  test("ends an event after its last day in its own zone", () => {
    const event = {
      startsOn: "2027-01-14",
      endsOn: "2027-01-15",
      timezone: "America/Los_Angeles",
    };
    expect(eventHasEnded(event, new Date("2027-01-16T07:59:00Z"))).toBe(false);
    expect(eventHasEnded(event, new Date("2027-01-16T08:00:00Z"))).toBe(true);
  });
});

// Intent: settings accepted dates in the past, while a running event must stay
// editable.
describe("changed event dates", () => {
  const current = {
    startsOn: "2027-01-10",
    endsOn: "2027-01-20",
    timezone: "America/Los_Angeles",
  };
  // Still 14 January in Los Angeles.
  const now = new Date("2027-01-15T07:00:00Z");

  const change = (dates: Partial<typeof current>) =>
    pastEventDateChange({ current, proposed: { ...current, ...dates }, now });

  test("refuses only a date that was moved into the past", () => {
    expect(change({})).toBeUndefined();
    expect(change({ startsOn: "2027-01-13" })).toBe("startsOn");
    expect(change({ startsOn: "2027-01-14" })).toBeUndefined();
    expect(change({ endsOn: "2027-01-13" })).toBe("endsOn");
    expect(change({ endsOn: "2027-01-14" })).toBeUndefined();
  });

  test("leaves the unchanged dates of a finished event alone", () => {
    expect(
      pastEventDateChange({
        current,
        proposed: current,
        now: new Date("2027-02-01T12:00:00Z"),
      }),
    ).toBeUndefined();
  });
});
