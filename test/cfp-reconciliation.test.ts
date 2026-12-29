import { expect, test } from "vitest";

import {
  initialCfpBuilderKeys,
  nextCfpBuilderKeys,
  reconcileCfpEdits,
} from "../src/client/cfp-reconciliation";
import type { CfpDefinitionInput } from "../src/shared/cfps";

const base: CfpDefinitionInput = {
  name: "Share your systems story",
  deadline: "2028-07-01T09:00:00Z",
  formats: ["Talk", "Workshop"],
  customFields: [],
};
const withKeynote = [...base.formats, "Keynote"];

// Both versions stay available, and the organizer chooses where they overlap.
test.each([
  {
    title: "adds a saved format beside a local rename",
    local: { ...base, name: "Tell us how it runs" },
    saved: { ...base, formats: withKeynote, structureLocked: false },
    expected: {
      definition: {
        ...base,
        name: "Tell us how it runs",
        formats: withKeynote,
      },
      adopted: ["formats"],
      overlapping: [],
      locked: [],
    },
  },
  {
    title: "asks about formats that both versions changed",
    local: { ...base, formats: ["Talk", "Panel"] },
    saved: { ...base, formats: withKeynote, structureLocked: false },
    expected: {
      definition: { ...base, formats: ["Talk", "Panel"] },
      adopted: [],
      overlapping: ["formats"],
      locked: [],
    },
  },
  {
    title: "reports a local format that the structure lock rules out",
    local: { ...base, name: "Tell us how it runs", formats: withKeynote },
    saved: { ...base, structureLocked: true },
    expected: {
      definition: { ...base, name: "Tell us how it runs" },
      adopted: [],
      overlapping: [],
      locked: ["formats"],
    },
  },
  {
    title: "ignores spelling differences between a form and its saved copy",
    local: {
      ...base,
      name: "Share your systems story ",
      deadline: "2028-07-01T09:00:00.000Z",
      customFields: [
        { type: "short_text", key: "level", label: "Level", required: false },
      ],
    },
    saved: {
      ...base,
      customFields: [
        { key: "level", label: "Level", required: false, type: "short_text" },
      ],
      structureLocked: false,
    },
    expected: {
      definition: {
        ...base,
        name: "Share your systems story ",
        deadline: "2028-07-01T09:00:00.000Z",
        customFields: [
          { type: "short_text", key: "level", label: "Level", required: false },
        ],
      },
      adopted: [],
      overlapping: [],
      locked: [],
    },
  },
] satisfies {
  title: string;
  local: CfpDefinitionInput;
  saved: CfpDefinitionInput & { structureLocked: boolean };
  expected: ReturnType<typeof reconcileCfpEdits>;
}[])("$title", ({ local, saved, expected }) => {
  expect(reconcileCfpEdits({ base, local, saved })).toEqual(expected);
});

test("keeps a builder mounted when another organizer publishes its draft", () => {
  const editing = nextCfpBuilderKeys(initialCfpBuilderKeys, {
    draftId: "draft",
  });
  const published = nextCfpBuilderKeys(editing, { openId: "draft" });
  expect(published.byCfpId.draft).toBe(editing.byCfpId.draft);
});

test("keeps a blank builder mounted when a draft appears, then starts a new one", () => {
  const blank = nextCfpBuilderKeys(initialCfpBuilderKeys, {});
  const drafted = nextCfpBuilderKeys(blank, { draftId: "draft" });
  const published = nextCfpBuilderKeys(drafted, { openId: "draft" });
  expect(blank.blankCount).toBe(0);
  expect(drafted.byCfpId.draft).toBe("blank-0");
  expect(published.byCfpId.draft).toBe("blank-0");
  expect(published.blankCount).toBe(1);
});
