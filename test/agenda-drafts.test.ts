import { describe, expect, test } from "vitest";

import type { WorkingItem } from "../src/client/agenda-calendar-model";
import {
  editDraft,
  rebaseDraft,
  reconcileDraft,
  startDraft,
  type DraftFields,
  type DraftGroup,
} from "../src/client/agenda-draft";
import { createAgendaWriteQueue } from "../src/client/agenda-write-queue";

// Intent: the agenda QA repairs - typing survives saves and other people's changes,
// and only the latest acknowledged edits are published.

const opening: WorkingItem = {
  id: "00000000-0000-4000-8000-000000000001",
  kind: "service",
  programItemId: null,
  title: null,
  serviceTitle: "Registration",
  serviceScope: "event",
  roomId: null,
  roomName: null,
  roomArchivedAt: null,
  startsAtLocal: "2028-08-10T09:00",
  endsAtLocal: "2028-08-10T10:00",
  revision: 3,
  canceled: false,
  format: null,
  trackName: null,
  conflicts: [],
  problems: [],
  speakers: [],
};
const groups: DraftGroup[] = ["title", "where", "when"];
const typed: Record<DraftGroup, Partial<DraftFields>> = {
  title: { title: "Welcome desk " },
  where: { scope: "room", roomId: "typed-room" },
  when: { startsAtLocal: "2028-08-10T08:00" },
};
const otherSave: Record<DraftGroup, Partial<WorkingItem>> = {
  title: { serviceTitle: "Doors open" },
  where: { serviceScope: "room", roomId: "saved-room" },
  when: { startsAtLocal: "2028-08-10T08:30" },
};
const agreeingSave: Record<DraftGroup, Partial<WorkingItem>> = {
  title: { serviceTitle: "Welcome desk" },
  where: { serviceScope: "room", roomId: "typed-room" },
  when: { startsAtLocal: "2028-08-10T08:00" },
};

// What each detail holds once the draft moves onto the newer version, and whether the two differ.
type Expected = { value: Partial<DraftFields>; differs: boolean };
type Saved = "same" | "other" | "agrees";
const expected: Record<
  DraftGroup,
  Record<"typed" | "untouched", Record<Saved, Expected>>
> = {
  title: {
    typed: {
      same: { value: { title: "Welcome desk " }, differs: true },
      other: { value: { title: "Welcome desk " }, differs: true },
      agrees: { value: { title: "Welcome desk " }, differs: false },
    },
    untouched: {
      same: { value: { title: "Registration" }, differs: false },
      other: { value: { title: "Doors open" }, differs: true },
      agrees: { value: { title: "Welcome desk" }, differs: true },
    },
  },
  where: {
    typed: {
      same: { value: { scope: "room", roomId: "typed-room" }, differs: true },
      other: { value: { scope: "room", roomId: "typed-room" }, differs: true },
      agrees: {
        value: { scope: "room", roomId: "typed-room" },
        differs: false,
      },
    },
    untouched: {
      same: { value: { scope: "event", roomId: "" }, differs: false },
      other: { value: { scope: "room", roomId: "saved-room" }, differs: true },
      agrees: { value: { scope: "room", roomId: "typed-room" }, differs: true },
    },
  },
  when: {
    typed: {
      same: { value: times("08:00"), differs: true },
      other: { value: times("08:00"), differs: true },
      agrees: { value: times("08:00"), differs: false },
    },
    untouched: {
      same: { value: times("09:00"), differs: false },
      other: { value: times("08:30"), differs: true },
      agrees: { value: times("08:00"), differs: true },
    },
  },
};

describe("drafts of an agenda item", () => {
  // Each of the three groups is typed or not, and saved elsewhere as nothing, another value or the same value.
  const choices = (["typed", "untouched"] as const).flatMap((mine) =>
    (["same", "other", "agrees"] as const).map((saved) => ({ mine, saved })),
  );
  const cases = choices.flatMap((title) =>
    choices.flatMap((where) => choices.map((when) => ({ title, where, when }))),
  );

  test(`keeps typed details and never replaces an unseen change, in all ${cases.length} combinations`, () => {
    expect(cases).toHaveLength(216);
    for (const combination of cases) {
      const name = JSON.stringify(combination);
      let draft = startDraft(opening);
      let saved: WorkingItem = { ...opening, revision: 4 };
      for (const group of groups) {
        const { mine, saved: change } = combination[group];
        if (mine === "typed") draft = editDraft(draft, typed[group]);
        if (change === "other") saved = { ...saved, ...otherSave[group] };
        if (change === "agrees") saved = { ...saved, ...agreeingSave[group] };
      }
      const outcomes = groups.map((group) => {
        const { mine, saved: change } = combination[group];
        return { mine, ...expected[group][mine][change] };
      });
      const merged = outcomes.reduce<Partial<DraftFields>>(
        (fields, { value }) => ({ ...fields, ...value }),
        {},
      );
      const conflicts =
        outcomes.some(({ mine }) => mine === "typed") &&
        outcomes.some(({ differs }) => differs);

      const result = reconcileDraft(draft, saved);

      expect(result.conflict, name).toBe(conflicts);
      // In a conflict the draft keeps its old version, so the server refuses it until the person chooses.
      expect(result.draft.base.revision, name).toBe(conflicts ? 3 : 4);
      if (!conflicts) expect(result.draft.fields, name).toEqual(merged);
      expect(rebaseDraft(draft, saved).fields, name).toEqual(merged);
    }
  });
});

function times(start: string) {
  return {
    startsAtLocal: `2028-08-10T${start}`,
    endsAtLocal: "2028-08-10T10:00",
  };
}

describe("the agenda save queue", () => {
  type Step = { kind: "a" | "b" | "publish"; accepted: boolean };
  const steps: Step[] = (["a", "b", "publish"] as const).flatMap((kind) =>
    [true, false].map((accepted) => ({ kind, accepted })),
  );
  const longest = 4;

  test(`publishes only after every earlier edit was accepted, in every order of up to ${longest} actions`, async () => {
    let sequences: Step[][] = [[]];
    let checked = 0;
    for (let length = 1; length <= longest; length += 1) {
      sequences = sequences.flatMap((sequence) =>
        steps.map((step) => [...sequence, step]),
      );
      for (const sequence of sequences) {
        await checkSequence(sequence);
        checked += 1;
      }
    }
    expect(checked).toBe(6 + 36 + 216 + 1296);
  });

  async function checkSequence(sequence: Step[]) {
    const name = sequence
      .map(({ kind, accepted }) => `${kind}${accepted ? "+" : "-"}`)
      .join(" ");
    const accepted = new Set<number>();
    let running = 0;
    const queue = createAgendaWriteQueue(() => undefined);
    const outcomes = await Promise.all(
      sequence.map((step, index) => {
        const task = async () => {
          running += 1;
          expect(running, `${name}: one at a time`).toBe(1);
          if (step.kind === "publish") {
            const earlier = sequence
              .slice(0, index)
              .flatMap(({ kind }, at) => (kind === "publish" ? [] : [at]));
            expect(
              earlier.every((at) => accepted.has(at)),
              `${name}: published at ${index}`,
            ).toBe(true);
          }
          await Promise.resolve();
          running -= 1;
          if (!step.accepted) throw new Error("refused");
          accepted.add(index);
        };
        return step.kind === "publish"
          ? queue.publish(task)
          : queue.write(step.kind, task);
      }),
    );
    for (const [index, outcome] of outcomes.entries()) {
      const step = sequence[index];
      const builtOnFailure = sequence
        .slice(0, index)
        .some(
          (earlier, at) =>
            outcomes[at]?.status !== "saved" &&
            (step?.kind === "publish" || earlier.kind === step?.kind),
        );
      const answered = step?.accepted ? "saved" : "failed";
      expect(outcome.status, `${name} at ${index}`).toBe(
        builtOnFailure ? "skipped" : answered,
      );
    }
  }
});
