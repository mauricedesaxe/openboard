import calendarZones from "moment-timezone/data/packed/latest.json";
import { describe, expect, test } from "vitest";
import { z } from "zod";

import { eventSettingsInputSchema } from "../src/shared/events";
import {
  currentTimezoneName,
  isSameTimezone,
  matchTimezoneName,
  searchTimezones,
  timezones,
} from "../src/shared/timezones";

// Intl.supportedValuesOf("timeZone") as read from Chromium 151 and WebKit 26.5.
import browserTimezones from "./fixtures/browser-timezones.json";
import { callTrpc, getResult, signIn } from "./support";

const offered = [
  ...new Set([...browserTimezones.chromium, ...browserTimezones.webkit]),
];

const details = {
  name: "Zone names event",
  startsOn: "2035-01-10",
  endsOn: "2035-01-12",
};

// Intent: event creation was refused in WebKit for Asia/Kolkata, and a stored
// Asia/Calcutta was shown as UTC and could not be saved.
describe("event timezone names", () => {
  test("accepts every name a browser offers", () => {
    const refused = offered.filter(
      (timezone) =>
        !eventSettingsInputSchema.safeParse({
          ...details,
          slug: "zone-names-event",
          timezone,
          expectedRevision: 1,
        }).success,
    );
    expect(refused).toEqual([]);
  });

  test("saves the names browsers disagree on exactly as given", async () => {
    const owner = await signIn("zone-names-owner@example.com");
    const slug = "zone-names-event";
    const created = await callTrpc(
      "events.create",
      { ...details, slug, timezone: "UTC" },
      owner.cookie,
    );
    expect(created.status).toBe(200);

    const disputed = offered.filter(
      (name) =>
        !browserTimezones.chromium.includes(name) ||
        !browserTimezones.webkit.includes(name),
    );
    const saved: string[] = [];
    for (const [index, timezone] of disputed.entries()) {
      const response = await callTrpc(
        "events.updateSettings",
        { ...details, slug, timezone, expectedRevision: index + 1 },
        owner.cookie,
      );
      saved.push(
        getResult(response.body, z.object({ timezone: z.string() })).timezone,
      );
    }
    expect(disputed).toContain("Asia/Kolkata");
    expect(disputed).toContain("Asia/Calcutta");
    expect(saved).toEqual(disputed);
  });

  test("keeps the same local time under an older and a current name", () => {
    const weeks = Array.from({ length: 5 * 52 }, (_, week) =>
      Date.UTC(2026, 0, 1 + week * 7),
    );
    const localTimes = (timeZone: string) => {
      const format = new Intl.DateTimeFormat("en-GB", {
        timeZone,
        dateStyle: "short",
        timeStyle: "short",
      });
      return weeks.map((instant) => format.format(instant)).join();
    };
    const moved = offered.filter((name) => {
      const current = currentTimezoneName(name);
      return !current || localTimes(name) !== localTimes(current);
    });
    expect(moved).toEqual([]);
  });

  // The agenda calendar silently shows UTC for a zone this library lacks.
  test("offers only zones the agenda calendar can show", () => {
    const known = new Set([
      ...calendarZones.zones.map((zone) => zone.split("|")[0]),
      ...calendarZones.links.flatMap((link) => link.split("|")),
    ]);
    expect(
      [...timezones, ...offered].filter((name) => !known.has(name)),
    ).toEqual([]);
  });

  test("treats two spellings as one zone and different zones as two", () => {
    expect(isSameTimezone("Asia/Calcutta", "Asia/Kolkata")).toBe(true);
    expect(isSameTimezone("Europe/Kiev", "Europe/Kyiv")).toBe(true);
    expect(isSameTimezone("Asia/Kolkata", "Asia/Colombo")).toBe(false);
  });

  test("finds a zone by its city, either spelling and any letter case", () => {
    expect(searchTimezones("kolkata")).toEqual([{ name: "Asia/Kolkata" }]);
    expect(searchTimezones("calcutta")).toEqual([
      { name: "Asia/Kolkata", olderName: "Asia/Calcutta" },
    ]);
    expect(searchTimezones("los angeles")).toEqual([
      { name: "America/Los_Angeles" },
    ]);
    expect(matchTimezoneName("asia/kolkata ")).toBe("Asia/Kolkata");
    expect(matchTimezoneName("Atlantis/Capital")).toBeUndefined();
  });

  // Intent: Etc/GMT+2 is two hours behind UTC, so suggesting it for "GMT+2"
  // would set the event four hours off.
  test("accepts reversed GMT offset names but never suggests them", () => {
    expect(searchTimezones("GMT+2")).toEqual([]);
    expect(searchTimezones("etc/gmt-14")).toEqual([]);
    expect(matchTimezoneName("Etc/GMT+2")).toBe("Etc/GMT+2");
  });

  test("refuses an unknown name instead of storing UTC", async () => {
    const owner = await signIn("zone-unknown-owner@example.com");
    const response = await callTrpc(
      "events.create",
      {
        ...details,
        slug: "zone-unknown-event",
        timezone: "Atlantis/Capital",
      },
      owner.cookie,
    );
    expect(response.status).toBe(400);
  });
});
