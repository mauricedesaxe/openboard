import { expect, test } from "vitest";

import {
  describeCustomField,
  initialCfpBuilderKeys,
  nextCfpBuilderKeys,
  reconcileCfpEdits,
  withCorrectedFileTypes,
  withUsableFileTypes,
} from "../src/client/cfp-reconciliation";
import type { CfpDefinitionInput, CustomField } from "../src/shared/cfps";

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

// Repair asked for a sealed call whose file question accepts nothing: "Give
// existing impossible required forms a safe correction."
const slides: CustomField = {
  key: "slides",
  label: "Slides",
  type: "file",
  required: true,
  acceptedTypes: ["application/vnd.ms-powerpoint"],
  maxSizeMb: 5,
};
const sealed = { ...base, customFields: [slides], structureLocked: true };
const corrected = {
  ...sealed,
  customFields: [{ ...slides, acceptedTypes: ["application/pdf"] }],
};

test("keeps a file type correction when someone else renames the sealed form", () => {
  expect(
    reconcileCfpEdits({
      base: withUsableFileTypes(sealed),
      local: corrected,
      saved: withUsableFileTypes({ ...sealed, name: "Tell us how it runs" }),
    }),
  ).toMatchObject({
    definition: {
      name: "Tell us how it runs",
      customFields: corrected.customFields,
    },
    adopted: ["name"],
    overlapping: [],
    locked: [],
  });
});

test("gives way to a different correction already saved on the sealed form", () => {
  expect(
    reconcileCfpEdits({
      base: withUsableFileTypes(sealed),
      local: {
        ...sealed,
        customFields: [{ ...slides, acceptedTypes: ["image/png"] }],
      },
      saved: withUsableFileTypes(corrected),
    }),
  ).toMatchObject({
    definition: { customFields: corrected.customFields },
    locked: ["customFields"],
  });
});

test("does not take unusable file types for an edit", () => {
  const stored = {
    ...sealed,
    customFields: [
      {
        ...slides,
        acceptedTypes: ["application/vnd.ms-powerpoint", "application/pdf"],
      },
    ],
  };
  expect(
    reconcileCfpEdits({
      base: withUsableFileTypes(stored),
      local: withUsableFileTypes({ ...stored, name: "Share your story" }),
      saved: withUsableFileTypes({ ...stored, formats: withKeynote }),
    }),
  ).toMatchObject({
    definition: { customFields: corrected.customFields },
    adopted: ["formats"],
    overlapping: [],
    locked: [],
  });
});

test("lets an organizer save a sealed form whose file types someone else corrected", () => {
  const saved = {
    ...corrected,
    id: "3b0f6f0e-0c5a-4d0b-9f0e-7a2d3c1b5e64",
    revision: 2,
    status: "open" as const,
  };
  const untouched = {
    ...withUsableFileTypes(sealed),
    name: "Tell us how it runs",
  };

  expect(withCorrectedFileTypes(untouched, saved)).toEqual({
    ...untouched,
    customFields: corrected.customFields,
  });
  expect(
    withCorrectedFileTypes(untouched, { ...saved, structureLocked: false }),
  ).toEqual(untouched);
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

// Intent: the approved plan for sharing answers with reviewers. Two organizers
// who disagree only on sharing must be able to tell their versions apart.
test("names a question that is shown to reviewers", () => {
  const question: CustomField = {
    key: "prerequisites",
    label: "Prerequisites",
    type: "long_text",
    required: false,
  };

  expect(describeCustomField(question, [question])).toBe(
    "Prerequisites (long text, optional)",
  );
  const shared: CustomField = { ...question, sharedWithReviewers: true };
  expect(describeCustomField(shared, [shared])).toBe(
    "Prerequisites (long text, optional, shown to reviewers)",
  );
});
