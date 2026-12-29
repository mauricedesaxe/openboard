import { expect, test } from "vitest";

import { draftForForm } from "../src/client/proposal-form-changes";
import {
  cfpFormContractSchema,
  type CfpFormContract,
  type CustomField,
} from "../src/shared/cfps";
import {
  proposalDraftSchema,
  type ProposalDraft,
} from "../src/shared/submissions";

const level: CustomField = {
  key: "question_1",
  label: "Level",
  type: "single_select",
  required: false,
  options: ["Beginner", "Experienced"],
};
const equipment: CustomField = {
  key: "question_2",
  label: "What equipment do you need?",
  type: "long_text",
  required: true,
};
const webSystems = { id: "track-web", name: "Web systems" };
const firstForm = form(1, [level, equipment]);
const answered: ProposalDraft = {
  ...draftForForm(emptyDraft(), firstForm),
  step: 2,
  submitAfterSignIn: true,
  coreAnswers: {
    title: "Keeping a harbor system calm",
    abstract: "What we learned from ten years of tides.",
    format: "Talk",
    track: webSystems.id,
    speakerName: "Mira Holm",
    speakerEmail: "mira@example.com",
  },
  customAnswers: { question_1: "Beginner", question_2: "Two projectors" },
};
const withOutline: ProposalDraft = {
  ...draftForForm(
    emptyDraft(),
    form(1, [
      level,
      equipment,
      {
        key: "question_3",
        label: "Session outline",
        type: "file",
        required: false,
        acceptedTypes: ["application/pdf"],
        maxSizeMb: 5,
      },
    ]),
  ),
  coreAnswers: answered.coreAnswers,
};
const nothing = { cleared: [], removed: [], added: [], reworded: [] };

// Text stays with a question of the same kind, and every answer that leaves the
// form is named, because an optional one would otherwise vanish unseen.
test.each([
  {
    title: "a question whose key a removed question used",
    changed: form(2, [
      level,
      { ...equipment, label: "Who is this session for?", required: false },
    ]),
    customAnswers: answered.customAnswers,
    review: {
      ...nothing,
      reworded: [
        {
          from: "What equipment do you need?",
          to: "Who is this session for?",
        },
      ],
    },
  },
  {
    title: "an optional choice that is gone",
    changed: form(2, [
      { ...level, options: ["Everyone", "Experts"] },
      equipment,
    ]),
    customAnswers: { question_2: "Two projectors" },
    review: { ...nothing, cleared: [{ label: "Level", answer: "Beginner" }] },
  },
  {
    title: "a question replaced by one of another kind",
    changed: form(2, [
      level,
      {
        key: "question_2",
        label: "Session outline",
        type: "file",
        required: true,
        acceptedTypes: ["application/pdf"],
        maxSizeMb: 5,
      },
    ]),
    customAnswers: { question_1: "Beginner" },
    review: {
      ...nothing,
      removed: [
        { label: "What equipment do you need?", answer: "Two projectors" },
      ],
      added: ["Session outline"],
    },
  },
  {
    title: "a format and a track that are gone",
    changed: {
      ...firstForm,
      formRevision: 2,
      formats: ["Workshop"],
      tracks: [],
    },
    customAnswers: answered.customAnswers,
    review: {
      ...nothing,
      cleared: [{ label: "Format", answer: "Talk" }, { label: "Track" }],
    },
  },
])("names $title", ({ changed, customAnswers, review }) => {
  expect(draftForForm(answered, changed)).toMatchObject({
    customAnswers,
    formReview: review,
    step: 0,
    submitAfterSignIn: false,
  });
  expect(draftForForm(answered, changed).customAnswers).toEqual(customAnswers);
});

test("names a removed file question, whose chosen file the draft does not hold", () => {
  expect(
    draftForForm(withOutline, form(2, [level, equipment])).formReview,
  ).toEqual({ ...nothing, removed: [{ label: "Session outline" }] });
});

// The server attaches a file by its question's key alone, so one left behind
// would reach the organizers under the question that took the key.
test("drops a chosen and uploaded file when a text question takes its key", () => {
  const uploaded = proposalDraftSchema.parse({
    ...withOutline,
    fileAnswers: { question_3: "2f1f3f0a-6d3c-4c57-8f0e-5a4a0f6f5d21" },
    fileChoices: {
      question_3: {
        status: "confirmed",
        uploadId: "2f1f3f0a-6d3c-4c57-8f0e-5a4a0f6f5d21",
        fileName: "outline.pdf",
      },
    },
  });
  const changed = form(2, [
    level,
    equipment,
    { ...equipment, key: "question_3", label: "Anything else?" },
  ]);

  const reopened = draftForForm(uploaded, changed);

  expect(reopened.fileAnswers).toEqual({});
  expect(reopened.fileChoices).toEqual({});
  expect(reopened.formReview).toEqual({
    ...nothing,
    removed: [{ label: "Session outline" }],
    added: ["Anything else?"],
  });
});

test("keeps the first changes named when the form changes again", () => {
  const second = form(2, [equipment]);
  const third = form(3, []);

  expect(
    draftForForm(draftForForm(answered, second), third).formReview,
  ).toEqual({
    ...nothing,
    removed: [
      { label: "Level", answer: "Beginner" },
      { label: "What equipment do you need?", answer: "Two projectors" },
    ],
  });
});

test("asks for no review when nothing was answered or the form is the same", () => {
  const changed = form(2, [equipment]);

  expect(
    draftForForm(draftForForm(emptyDraft(), firstForm), changed).formReview,
  ).toBeUndefined();
  expect(draftForForm(answered, firstForm)).toBe(answered);
});

test("sends a draft saved before forms were recorded only while its choices remain", () => {
  const older = { ...answered, form: undefined };

  expect(draftForForm(older, firstForm)).toMatchObject({
    submitAfterSignIn: true,
    form: { formRevision: 1 },
  });
  expect(
    draftForForm(older, { ...firstForm, formats: ["Workshop"] }),
  ).toMatchObject({
    submitAfterSignIn: false,
    formReview: { ...nothing, cleared: [{ label: "Format", answer: "Talk" }] },
  });
});

function form(
  formRevision: number,
  customFields: CustomField[],
): CfpFormContract {
  return cfpFormContractSchema.parse({
    event: {
      name: "Harbor Systems Conference",
      slug: "harbor-systems",
      startsOn: "2028-08-10",
      endsOn: "2028-08-12",
      timezone: "Europe/Berlin",
    },
    cfpId: "cfp-harbor",
    formRevision,
    name: "Share your systems story",
    deadline: "2028-07-01T09:00:00Z",
    coreFields: {
      title: { required: true },
      abstract: { required: true },
      format: { required: true },
      track: { required: true },
      proposedSpeakers: { required: true },
    },
    formats: ["Talk", "Workshop"],
    tracks: [webSystems],
    customFields,
  });
}

function emptyDraft(): ProposalDraft {
  return proposalDraftSchema.parse({
    clientDraftId: "7c5f0f0e-3f0b-4a53-9f43-0d6b8a4b3c11",
    step: 0,
    coreAnswers: {
      abstract: "",
      format: "",
      speakerEmail: "",
      speakerName: "",
      title: "",
      track: "",
    },
    customAnswers: {},
  });
}
