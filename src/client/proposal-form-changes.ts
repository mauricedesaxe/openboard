import {
  visibleCustomFields,
  type CfpFormContract,
  type CustomField,
} from "../shared/cfps";
import type { ProposalDraft, ProposalFormReview } from "../shared/submissions";

export function answersForm(
  draft: ProposalDraft,
  { cfpId, formRevision }: Pick<CfpFormContract, "cfpId" | "formRevision">,
): boolean {
  return (
    draft.form?.cfpId === cfpId && draft.form.formRevision === formRevision
  );
}

/**
 * Ties a draft to the form it is shown with. When that form differs from the
 * one the draft answered, the draft also lists what the applicant has to check.
 */
export function draftForForm(
  draft: ProposalDraft,
  form: CfpFormContract | undefined,
): ProposalDraft {
  if (!form || answersForm(draft, form)) return draft;
  const tied = {
    ...draft,
    form: {
      cfpId: form.cfpId,
      formRevision: form.formRevision,
      questions: form.customFields.map(({ key, label, type }) => ({
        key,
        label,
        type,
      })),
    },
  };
  if (!hasAnswers(draft)) return tied;

  const { answered, review } = answersOffered(tied, draft.form, form);
  // Drafts saved before forms were recorded have nothing to compare with, so
  // only a choice that is gone shows that the form changed.
  if (!draft.form && review.cleared.length === 0) return tied;
  return {
    ...answered,
    formReview: draft.formReview
      ? {
          cleared: [...draft.formReview.cleared, ...review.cleared],
          removed: [...draft.formReview.removed, ...review.removed],
          added: [...draft.formReview.added, ...review.added],
          reworded: [...draft.formReview.reworded, ...review.reworded],
        }
      : review,
    submitAfterSignIn: false,
    step: 0,
  };
}

function answersOffered(
  draft: ProposalDraft,
  previous: ProposalDraft["form"],
  form: CfpFormContract,
): { answered: ProposalDraft; review: ProposalFormReview } {
  const questions = changedQuestions(previous?.questions ?? [], form);
  const customAnswers = { ...draft.customAnswers };
  const fileAnswers = { ...draft.fileAnswers };
  const fileChoices = draft.fileChoices && { ...draft.fileChoices };
  for (const { key } of questions.removed) {
    delete customAnswers[key];
    delete fileAnswers[key];
    delete fileChoices?.[key];
  }
  const goneChoices = form.customFields.flatMap((field) => {
    const answer = customAnswers[field.key];
    return field.type === "single_select" &&
      answer &&
      !field.options.includes(answer)
      ? [{ field, answer }]
      : [];
  });
  for (const { field } of goneChoices) delete customAnswers[field.key];
  const visible = visibleCustomFields(form.customFields, customAnswers);
  const core = coreAnswersOffered(draft.coreAnswers, form);

  return {
    answered: {
      ...draft,
      coreAnswers: core.answers,
      customAnswers,
      fileAnswers,
      fileChoices,
    },
    review: {
      cleared: [
        ...core.cleared,
        ...goneChoices
          .filter(({ field }) => visible.includes(field))
          .map(({ field, answer }) => ({ label: field.label, answer })),
      ],
      removed: questions.removed
        // Older drafts do not record a chosen file, so a file question is
        // always named.
        .filter(({ key, type }) => type === "file" || draft.customAnswers[key])
        .map(({ key, label }) => ({
          label,
          answer: draft.customAnswers[key] || undefined,
        })),
      added: previous
        ? questions.added
            .filter((field) => visible.includes(field))
            .map(({ label }) => label)
        : [],
      reworded: questions.reworded
        .filter(({ field }) => visible.includes(field))
        .map(({ from, field }) => ({ from, to: field.label })),
    },
  };
}

function coreAnswersOffered(
  answers: ProposalDraft["coreAnswers"],
  form: CfpFormContract,
) {
  const { format, track } = answers;
  const formatGone = format !== "" && !form.formats.includes(format);
  const trackGone = track !== "" && !form.tracks.some(({ id }) => id === track);
  return {
    answers: {
      ...answers,
      ...(formatGone ? { format: "" } : {}),
      ...(trackGone ? { track: "" } : {}),
    },
    cleared: [
      ...(formatGone ? [{ label: "Format", answer: format }] : []),
      ...(trackGone ? [{ label: "Track" }] : []),
    ],
  };
}

type RecordedQuestion = NonNullable<ProposalDraft["form"]>["questions"][number];

/**
 * A removed question's key can be given to a later question. One of the same
 * kind counts as reworded, so its answer stays; any other replaces it.
 */
function changedQuestions(
  before: RecordedQuestion[],
  { customFields }: CfpFormContract,
) {
  const sameQuestion = (field: CustomField, question: RecordedQuestion) =>
    field.key === question.key &&
    answerKind(field.type) === answerKind(question.type);
  return {
    removed: before.filter(
      (question) =>
        !customFields.some((field) => sameQuestion(field, question)),
    ),
    added: customFields.filter(
      (field) => !before.some((question) => sameQuestion(field, question)),
    ),
    reworded: customFields.flatMap((field) => {
      const from = before.find((question) => sameQuestion(field, question));
      return from && from.label !== field.label
        ? [{ from: from.label, field }]
        : [];
    }),
  };
}

function answerKind(type: CustomField["type"]): string {
  return type === "short_text" || type === "long_text" ? "text" : type;
}

function hasAnswers(draft: ProposalDraft): boolean {
  return [
    ...Object.values(draft.coreAnswers),
    ...Object.values(draft.customAnswers),
    ...Object.values(draft.fileAnswers),
  ].some((answer) => answer.trim() !== "");
}
