import { afterAll, beforeAll, describe, expect, test, vi } from "vitest";

import { day, Organizer, type Action, type Agenda } from "./agenda-organizer";

// Intent: the agenda QA repairs (C06, C07, H16). A written check of the two events' rules
// tried every order of actions and answers. Each order that broke a rule there once its
// safeguard was removed is replayed here on the real editor and the real server, beside
// orders that broke an earlier version. The wait for an earlier visit's saves is the page's
// own, so agenda-edits.e2e.ts replays that one.

const untouched: Agenda = {
  blocks: ["Opening"],
  session: { canceled: false, start: `${day}T11:00` },
};
const canceled: Agenda = {
  blocks: ["Opening"],
  session: { canceled: true, start: `${day}T11:00` },
};

const replays: Array<{
  safeguard: string;
  order: Action[];
  cliff: Agenda;
  /** Titles on the public agenda. Both events start published with "Opening" and "Talk". */
  published: string[];
  /** The public agenda's revision. An accepted publication makes the second one. */
  revision?: number;
  failures?: number;
  /** How many of the failures offer Retry. */
  retries?: number;
}> = [
  {
    safeguard: "publishing saves the open edit first",
    order: ["type", "publish", "accept Cliff", "accept Cliff"],
    cliff: { ...untouched, blocks: ["Renamed"] },
    published: ["Renamed", "Talk"],
    revision: 2,
  },
  {
    safeguard: "a request names the event it was made in",
    order: ["type", "switch", "accept Cliff"],
    cliff: { ...untouched, blocks: ["Renamed"] },
    published: ["Opening", "Talk"],
  },
  {
    safeguard: "a new block is added to the event it was made in",
    order: ["add", "switch", "accept Cliff"],
    cliff: { ...untouched, blocks: ["Lunch", "Opening"] },
    published: ["Opening", "Talk"],
  },
  {
    safeguard: "publishing waits for an answer, even when the change is stored",
    order: ["add", "lose Cliff", "publish"],
    cliff: { ...untouched, blocks: ["Lunch", "Opening"] },
    published: ["Opening", "Talk"],
    failures: 1,
  },
  {
    safeguard: "a retry does not add a block that someone deleted",
    order: [
      "add",
      "lose Cliff",
      "colleague deletes the block",
      "retry",
      "accept Cliff",
    ],
    cliff: untouched,
    published: ["Opening", "Talk"],
    failures: 1,
  },
  {
    safeguard: "a block deleted while its retry waits is not added again",
    order: [
      "add",
      "lose Cliff",
      "retry",
      "colleague deletes the block",
      "accept Cliff",
    ],
    cliff: untouched,
    published: ["Opening", "Talk"],
    failures: 1,
  },
  {
    safeguard: "a retry does not place a session that someone returned",
    order: [
      "return",
      "accept Cliff",
      "place",
      "lose Cliff",
      "colleague returns the session",
      "read again",
      "retry",
      "accept Cliff",
    ],
    cliff: { ...untouched, session: undefined },
    published: ["Opening", "Talk"],
    failures: 1,
  },
  {
    safeguard: "a session dropped twice is sent once",
    order: [
      "return",
      "accept Cliff",
      "add",
      "place",
      "place",
      "accept Cliff",
      "accept Cliff",
      "colleague returns the session",
    ],
    cliff: { blocks: ["Lunch", "Opening"], session: undefined },
    published: ["Opening", "Talk"],
    failures: 1,
    retries: 0,
  },
  {
    safeguard: "a second drop that never went out keeps the version it saw",
    order: [
      "return",
      "accept Cliff",
      "add",
      "place",
      "place",
      "accept Cliff",
      "lose Cliff",
      "colleague returns the session",
      "read again",
      "retry",
      "accept Cliff",
    ],
    cliff: { blocks: ["Lunch", "Opening"], session: undefined },
    published: ["Opening", "Talk"],
    failures: 1,
    retries: 0,
  },
  {
    safeguard: "a waiting drop does not place a session someone returned since",
    order: [
      "return",
      "accept Cliff",
      "add",
      "place",
      "colleague places and returns the session",
      "accept Cliff",
      "accept Cliff",
    ],
    cliff: { blocks: ["Lunch", "Opening"], session: undefined },
    published: ["Opening", "Talk"],
    failures: 1,
    retries: 0,
  },
  {
    safeguard: "a session dropped again while it is being placed is not sent",
    order: [
      "return",
      "accept Cliff",
      "place",
      "place",
      "lose Cliff",
      "colleague returns the session",
      "read again",
      "retry",
      "accept Cliff",
    ],
    cliff: { ...untouched, session: undefined },
    published: ["Opening", "Talk"],
    failures: 1,
    retries: 0,
  },
  {
    safeguard: "a session whose placement never arrived is placed by a retry",
    order: [
      "return",
      "place",
      "accept Cliff",
      "fail Cliff",
      "retry",
      "accept Cliff",
      "publish",
      "accept Cliff",
    ],
    cliff: untouched,
    published: ["Opening", "Talk"],
    revision: 2,
  },
  {
    safeguard: "a retried Undo is published",
    order: [
      "add",
      "accept Cliff",
      "undo",
      "fail Cliff",
      "retry",
      "publish",
      "accept Cliff",
      "accept Cliff",
    ],
    cliff: untouched,
    published: ["Opening", "Talk"],
    revision: 2,
  },
  {
    safeguard: "publishing waits for a change that did not save",
    order: ["add", "fail Cliff", "publish"],
    cliff: untouched,
    published: ["Opening", "Talk"],
    failures: 1,
  },
  {
    safeguard: "a retry replaces the failure it retries",
    order: [
      "add",
      "fail Cliff",
      "retry",
      "accept Cliff",
      "publish",
      "accept Cliff",
    ],
    cliff: { ...untouched, blocks: ["Lunch", "Opening"] },
    published: ["Lunch", "Opening", "Talk"],
    revision: 2,
  },
  {
    safeguard: "a retried Undo of a deleted block replaces its failure",
    order: [
      "delete",
      "accept Cliff",
      "undo",
      "fail Cliff",
      "retry",
      "accept Cliff",
      "publish",
      "accept Cliff",
    ],
    cliff: untouched,
    published: ["Opening", "Talk"],
    revision: 2,
  },
  {
    safeguard: "a block whose answer was lost is added once",
    order: [
      "add",
      "lose Cliff",
      "retry",
      "accept Cliff",
      "publish",
      "accept Cliff",
    ],
    cliff: { ...untouched, blocks: ["Lunch", "Opening"] },
    published: ["Lunch", "Opening", "Talk"],
    revision: 2,
  },
  {
    safeguard: "a change made from an older version is refused",
    order: ["cancel", "colleague moves the session", "accept Cliff"],
    cliff: {
      ...untouched,
      session: { canceled: false, start: `${day}T15:00` },
    },
    published: ["Opening", "Talk"],
    failures: 1,
  },
  {
    safeguard: "an Undo keeps a returned session canceled",
    order: [
      "cancel",
      "return",
      "accept Cliff",
      "accept Cliff",
      "undo",
      "accept Cliff",
      "publish",
      "accept Cliff",
    ],
    cliff: canceled,
    published: ["Opening"],
    revision: 2,
  },
  {
    safeguard: "an Undo does not cancel a session whose cancel never saved",
    order: [
      "cancel",
      "return",
      "fail Cliff",
      "retry return",
      "accept Cliff",
      "undo",
      "accept Cliff",
    ],
    cliff: untouched,
    published: ["Opening", "Talk"],
  },
  {
    safeguard: "words typed back over a retried older save are kept",
    order: [
      "type",
      "switch",
      "fail Cliff",
      "switch",
      "retry",
      "type",
      "accept Cliff",
      "wait",
      "accept Cliff",
    ],
    cliff: untouched,
    published: ["Opening", "Talk"],
  },
];

beforeAll(() => {
  // The editor uses only the window's timers.
  vi.stubGlobal("window", globalThis);
});
afterAll(() => {
  vi.unstubAllGlobals();
});

describe("orders that break a rule without its safeguard", () => {
  test.each(replays.map((replay, index) => ({ ...replay, index })))(
    "$safeguard",
    async ({ order, cliff, index, ...expected }) => {
      const organizer = await Organizer.open(index);
      for (const action of order) await organizer.act(action);

      expect(await organizer.stored("Cliff")).toEqual(cliff);
      expect(await organizer.published("Cliff")).toEqual({
        titles: expected.published,
        revision: expected.revision ?? 1,
      });
      const failures = organizer.failures("Cliff");
      expect(failures).toHaveLength(expected.failures ?? 0);
      if (expected.retries !== undefined) {
        expect(failures.filter(({ retry }) => retry)).toHaveLength(
          expected.retries,
        );
      }
      expect(await organizer.stored("Bay")).toEqual(untouched);
      expect(await organizer.published("Bay")).toEqual({
        titles: ["Opening", "Talk"],
        revision: 1,
      });
      expect(organizer.unanswered()).toBe(0);
    },
  );
});
