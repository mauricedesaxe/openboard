import { describe, expect, test } from "vitest";

import {
  forgetOthersReturn,
  forgetPrivateReturn,
  historyEntryOwner,
  leaveForSignIn,
  ownHistoryEntry,
  returnAfterSignIn,
  sessionEndedUnexpectedly,
} from "../src/client/sign-in-return";

// Intent: a session that ends returns the same person to their page and nobody
// else to it, while ordinary and invitation links keep working (QA groups H01
// and M02).

describe("returning after sign-in", () => {
  const people = ["ana", "ben", "chloe"];
  const LONGEST = 4;

  // Rule: a page one person was using is opened after sign-in only for them,
  // whether they left from it or somebody went Back to it.
  test(`returns only the same person, in every order of up to ${LONGEST} sign-ins in one tab with and without Back`, () => {
    let orders = 0;
    const visit = (stays: { person: string; back: boolean }[]) => {
      if (stays.length > 0) {
        orders += 1;
        const storage = tabStorage();
        stays.forEach(({ person, back }, index) => {
          forgetOthersReturn(storage, person);
          const previous = stays[index - 1];
          expect(returnAfterSignIn(storage, null, person)).toBe(
            previous?.person === person
              ? `/events/of-${person}/${previous.back ? "team" : "rooms"}`
              : "/",
          );
          forgetPrivateReturn(storage);

          const [team, rooms] = [historyEntry(), historyEntry()];
          ownHistoryEntry(team, person);
          ownHistoryEntry(rooms, person);
          const leave = (entry: typeof team, page: string) =>
            leaveForSignIn(
              storage,
              historyEntryOwner(entry),
              `/events/of-${person}/${page}`,
              "signed-out",
            );
          expect(leave(rooms, "rooms")).toBe("/sign-in");
          if (back) expect(leave(team, "team")).toBe("/sign-in");
        });
      }
      if (stays.length === LONGEST) return;
      for (const person of people) {
        for (const back of [false, true]) visit([...stays, { person, back }]);
      }
    };
    visit([]);
    expect(orders).toBe(6 + 36 + 216 + 1296);
  });

  test("keeps the page private when it is reloaded after the session ends", () => {
    const storage = tabStorage();
    const entry = historyEntry();
    ownHistoryEntry(entry, "ana");
    const leave = () =>
      leaveForSignIn(
        storage,
        historyEntryOwner(entry),
        "/submissions/secret-id",
        "session-ended",
      );
    leave();
    expect(leave()).toBe("/sign-in");
    expect(sessionEndedUnexpectedly(storage)).toBe(true);
    expect(returnAfterSignIn(storage, null, "ben")).toBe("/");
  });

  test("keeps what the router stored in the entry", () => {
    const entry = historyEntry({ idx: 3, key: "abc", usr: null });
    ownHistoryEntry(entry, "ana");
    expect(entry.state).toMatchObject({ idx: 3, key: "abc", usr: null });
  });

  test("opens a link followed while signed out for whoever signs in", () => {
    const storage = tabStorage();
    ownHistoryEntry(historyEntry(), "ana");
    expect(
      leaveForSignIn(
        storage,
        historyEntryOwner(historyEntry()),
        "/events/pycon/review?tab=mine",
        "session-ended",
      ),
    ).toBe("/sign-in?returnTo=%2Fevents%2Fpycon%2Freview%3Ftab%3Dmine");
    expect(
      returnAfterSignIn(storage, "/events/pycon/review?tab=mine", "ben"),
    ).toBe("/events/pycon/review?tab=mine");
  });

  test("lets an invitation decide the return after another person's session", () => {
    const storage = tabStorage();
    const entry = historyEntry();
    ownHistoryEntry(entry, "ana");
    leaveForSignIn(
      storage,
      historyEntryOwner(entry),
      "/events/of-ana",
      "signed-out",
    );
    expect(returnAfterSignIn(storage, "/invitations/abc", "ben")).toBe(
      "/invitations/abc",
    );
    expect(returnAfterSignIn(storage, "//elsewhere.example", "ben")).toBe("/");
  });
});

function tabStorage() {
  const values = new Map<string, string>();
  return {
    getItem: (key: string) => values.get(key) ?? null,
    removeItem: (key: string) => void values.delete(key),
    setItem: (key: string, value: string) => void values.set(key, value),
  };
}

function historyEntry(state: unknown = null) {
  return {
    state,
    replaceState(next: unknown) {
      this.state = next;
    },
  };
}
