import { expect, test } from "vitest";

import { proposalStepProblem } from "../src/client/proposal-form";
import { cfpFormContractSchema } from "../src/shared/cfps";
import {
  proposalContentSchema,
  type ProposalDraft,
} from "../src/shared/submissions";

const trackId = "0b8f6a52-5a0c-4c7e-8f0a-6d6a4b1f2c11";
const required = { required: true };
const form = cfpFormContractSchema.parse({
  event: {
    name: "Practical Web 2027",
    slug: "practical-web-2027",
    startsOn: "2027-05-12",
    endsOn: "2027-05-13",
    timezone: "Europe/London",
  },
  cfpId: "3c0f1c0e-8a57-4c0a-9d5b-2f1a7a4be001",
  formRevision: 1,
  name: "Talks",
  deadline: "2027-02-01T18:00:00Z",
  coreFields: {
    title: required,
    abstract: required,
    format: required,
    track: required,
    proposedSpeakers: required,
  },
  formats: ["Talk"],
  tracks: [{ id: trackId, name: "Web systems" }],
  customFields: [
    {
      key: "takeaway",
      label: "Main takeaway",
      type: "short_text",
      required: true,
    },
  ],
});

type Answer = { value: string; valid: boolean };
const words = (length: number) => "a".repeat(length);
const answers = {
  "public-title": [
    { value: "", valid: false },
    { value: "A", valid: false },
    { value: " A ", valid: false },
    { value: "AI", valid: true },
    { value: words(200), valid: true },
    { value: words(201), valid: false },
  ],
  "public-abstract": [
    { value: "Too short", valid: false },
    { value: "Ten chars.", valid: true },
    { value: words(10_000), valid: true },
    { value: words(10_001), valid: false },
  ],
  "public-format": [
    { value: "", valid: false },
    { value: "Talk", valid: true },
    { value: "Retired format", valid: false },
  ],
  "public-track": [
    { value: "", valid: false },
    { value: trackId, valid: true },
    { value: "9c1d2e3f-4a5b-4c6d-8e7f-0a1b2c3d4e5f", valid: false },
  ],
  "speaker-name": [
    { value: "I", valid: false },
    { value: "Ines Okafor", valid: true },
    { value: words(121), valid: false },
  ],
  "speaker-email": [
    { value: "ines@example", valid: false },
    { value: "Ines@Example.com", valid: true },
  ],
  takeaway: [
    { value: "  ", valid: false },
    { value: "Migrate one table at a time", valid: true },
    { value: words(20_001), valid: false },
  ],
} satisfies Record<string, Answer[]>;
type Control = keyof typeof answers;
type Chosen = Record<Control, Answer>;
const controlsByStep: Control[][] = [
  ["public-title", "public-abstract", "public-format", "public-track"],
  ["speaker-name", "speaker-email"],
  ["takeaway"],
];

// Repair asked for issue report M07: "Match per-step validation to server rules
// and focus the named field." Every combination of the boundary answers above.
test("each step stops at its first answer the server would refuse", () => {
  const combinations = everyCombination();
  expect(combinations).toHaveLength(3_888);
  for (const chosen of combinations) {
    const draft = draftFrom(chosen);
    for (const [step, controls] of controlsByStep.entries())
      expect(proposalStepProblem(step, form, draft)?.controlId).toBe(
        controls.find((control) => !chosen[control].valid),
      );
  }
});

test("answers that pass every step pass the submission rules", () => {
  const accepted = everyCombination().filter((chosen) =>
    Object.values(chosen).every(({ valid }) => valid),
  );
  expect(accepted).toHaveLength(4);
  for (const chosen of accepted)
    expect(
      proposalContentSchema.safeParse({
        title: chosen["public-title"].value,
        abstract: chosen["public-abstract"].value,
        format: chosen["public-format"].value,
        trackId: chosen["public-track"].value,
        proposedSpeakers: [
          {
            name: chosen["speaker-name"].value,
            email: chosen["speaker-email"].value,
          },
        ],
        customAnswers: { takeaway: chosen.takeaway.value },
        fileAnswers: {},
      }).success,
    ).toBe(true);
});

function everyCombination(): Chosen[] {
  const combinations: Chosen[] = [];
  for (const title of answers["public-title"])
    for (const abstract of answers["public-abstract"])
      for (const format of answers["public-format"])
        for (const track of answers["public-track"])
          for (const name of answers["speaker-name"])
            for (const email of answers["speaker-email"])
              for (const takeaway of answers.takeaway)
                combinations.push({
                  "public-title": title,
                  "public-abstract": abstract,
                  "public-format": format,
                  "public-track": track,
                  "speaker-name": name,
                  "speaker-email": email,
                  takeaway,
                });
  return combinations;
}

function draftFrom(chosen: Chosen): ProposalDraft {
  const value = (control: Control) => chosen[control].value;
  return {
    clientDraftId: "5f6f3c52-6d5e-4f0e-9a49-3d1a3f3f8f10",
    submitAfterSignIn: false,
    step: 0,
    coreAnswers: {
      title: value("public-title"),
      abstract: value("public-abstract"),
      format: value("public-format"),
      track: value("public-track"),
      speakerName: value("speaker-name"),
      speakerEmail: value("speaker-email"),
    },
    customAnswers: { takeaway: value("takeaway") },
    fileAnswers: {},
    fileChoices: {},
  };
}
