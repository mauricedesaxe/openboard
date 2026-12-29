import { describe, expect, test } from "vitest";

import {
  isFileTypeCorrection,
  nextCustomFieldKey,
  removeCustomField,
  type CustomField,
  visibleCustomFields,
} from "../src/shared/cfps";

describe("conditional CFP fields", () => {
  test("keeps chained fields hidden when their source becomes hidden", () => {
    const fields: CustomField[] = [
      {
        key: "audience",
        label: "Audience",
        type: "single_select",
        required: true,
        options: ["Beginner", "Experienced"],
      },
      {
        key: "format_detail",
        label: "Format detail",
        type: "single_select",
        required: true,
        options: ["Hands-on", "Lecture"],
        condition: { fieldKey: "audience", equals: "Experienced" },
      },
      {
        key: "equipment",
        label: "Equipment",
        type: "short_text",
        required: true,
        condition: { fieldKey: "format_detail", equals: "Hands-on" },
      },
    ];

    expect(
      visibleCustomFields(fields, {
        audience: "Experienced",
        format_detail: "Hands-on",
      }).map((field) => field.key),
    ).toEqual(["audience", "format_detail", "equipment"]);
    expect(
      visibleCustomFields(fields, {
        audience: "Beginner",
        format_detail: "Hands-on",
      }).map((field) => field.key),
    ).toEqual(["audience"]);
  });

  test("keeps generated keys and dependent conditions valid after removal", () => {
    const fields: CustomField[] = [
      {
        key: "question_1",
        label: "First",
        type: "single_select",
        required: false,
        options: ["Yes", "No"],
      },
      {
        key: "question_3",
        label: "Dependent",
        type: "short_text",
        required: false,
        condition: { fieldKey: "question_1", equals: "Yes" },
      },
    ];

    expect(nextCustomFieldKey(fields)).toBe("question_2");
    expect(removeCustomField(fields, 0)[0]?.condition).toBeUndefined();
  });
});

// Repair asked for issue report H05: "Give existing impossible required forms a
// safe correction without silently dropping a requirement." Every stored and
// proposed set of types below, each with every other kind of edit.
test("a sealed form only gains file types where it accepted none", () => {
  const storedTypes = [
    { type: "application/pdf", usable: ["application/pdf"] },
    { type: "image/png", usable: ["image/png"] },
    {
      type: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
      usable: [],
    },
    {
      type: "image/*",
      usable: ["image/jpeg", "image/png", "image/gif", "image/webp"],
    },
  ];
  const supported = [
    "application/pdf",
    "image/jpeg",
    "image/png",
    "image/gif",
    "image/webp",
  ];

  for (const chosen of nonEmptySubsets(storedTypes)) {
    const stored = [audience, outline(chosen.map(({ type }) => type))];
    const usable = new Set(chosen.flatMap((entry) => entry.usable));
    for (const types of nonEmptySubsets(supported)) {
      const context = `${JSON.stringify(stored[1])} to ${types.join()}`;
      expect(
        isFileTypeCorrection(stored, [audience, outline(types)]),
        context,
      ).toBe(
        usable.size === 0 ||
          supported.every((type) => usable.has(type) === types.includes(type)),
      );
      const otherEdits: CustomField[][] = [
        [audience, { ...outline(types), required: false }],
        [audience, { ...outline(types), label: "Slides" }],
        [
          audience,
          {
            ...outline(types),
            condition: { fieldKey: "audience", equals: "Beginner" },
          },
        ],
        [audience],
        [{ ...audience, options: ["Beginner"] }, outline(types)],
        [outline(types), audience],
      ];
      for (const edited of otherEdits)
        expect(isFileTypeCorrection(stored, edited), context).toBe(false);
    }
  }
});

const audience: CustomField & { type: "single_select" } = {
  key: "audience",
  label: "Audience",
  type: "single_select",
  required: true,
  options: ["Beginner", "Experienced"],
};

function outline(acceptedTypes: string[]): CustomField {
  return {
    key: "outline",
    label: "Session outline",
    type: "file",
    required: true,
    acceptedTypes,
    maxSizeMb: 1,
  };
}

function nonEmptySubsets<Value>(values: Value[]): Value[][] {
  let subsets: Value[][] = [[]];
  for (const value of values)
    subsets = [...subsets, ...subsets.map((subset) => [...subset, value])];
  return subsets.slice(1);
}
