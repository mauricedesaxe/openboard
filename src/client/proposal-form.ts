import { useEffect } from "react";
import { z } from "zod";

import {
  customAnswerProblem,
  isImpossibleFileField,
  visibleCustomFields,
  type CfpFormContract,
  type CustomField,
  type FileField,
} from "../shared/cfps";
import {
  proposalAnswersSchema,
  proposalContentSchema,
  proposedSpeakerInputSchema,
  type FileChoice,
  type ProposalDraft,
} from "../shared/submissions";

/** `controlId` is the DOM id of the control that needs attention. */
export type FieldProblem = { controlId: string; message: string };

const IDEA_FIELDS = {
  title: { controlId: "public-title", label: "Title" },
  abstract: { controlId: "public-abstract", label: "Abstract" },
  format: { controlId: "public-format", label: "Format" },
  trackId: { controlId: "public-track", label: "Track" },
} as const;

const SPEAKER_FIELDS = {
  name: { controlId: "speaker-name", label: "Proposed speaker name" },
  email: { controlId: "speaker-email", label: "Proposed speaker email" },
} as const;

export function proposalStepProblem(
  step: number,
  form: CfpFormContract,
  draft: ProposalDraft,
): FieldProblem | undefined {
  if (step === 0) return ideaProblem(form, draft.coreAnswers);
  if (step === 1) {
    return namedProblem(
      SPEAKER_FIELDS,
      proposedSpeakerInputSchema.safeParse({
        name: draft.coreAnswers.speakerName,
        email: draft.coreAnswers.speakerEmail,
      }).error?.issues[0],
    );
  }
  for (const field of visibleCustomFields(
    form.customFields,
    draft.customAnswers,
  )) {
    const message =
      field.type === "file"
        ? fileChoiceProblem(field, draft.fileChoices?.[field.key])
        : answerProblem(field, draft.customAnswers[field.key]);
    if (message) return { controlId: field.key, message };
  }
  return undefined;
}

function ideaProblem(
  form: CfpFormContract,
  answers: ProposalDraft["coreAnswers"],
): FieldProblem | undefined {
  const { title, abstract, format, trackId } = proposalContentSchema.shape;
  // A saved draft can outlive a format or track the organizer has removed.
  const ideaSchema = z.object({
    title,
    abstract,
    format: format.refine(
      (value) => form.formats.includes(value),
      "Choose one of the listed formats.",
    ),
    trackId: trackId.refine(
      (value) => form.tracks.some(({ id }) => id === value),
      "Choose one of the listed tracks.",
    ),
  });
  return namedProblem(
    IDEA_FIELDS,
    ideaSchema.safeParse({
      title: answers.title,
      abstract: answers.abstract,
      format: answers.format,
      trackId: answers.track,
    }).error?.issues[0],
  );
}

function namedProblem(
  fields: Record<string, { controlId: string; label: string }>,
  issue: { message: string; path: PropertyKey[] } | undefined,
): FieldProblem | undefined {
  const field = issue && fields[String(issue.path[0])];
  return field
    ? {
        controlId: field.controlId,
        message: `${field.label}: ${issue.message}`,
      }
    : undefined;
}

function answerProblem(
  field: Exclude<CustomField, FileField>,
  value: string | undefined,
): string | undefined {
  const problem =
    customAnswerProblem(field, value) ??
    proposalAnswersSchema.safeParse({ [field.key]: value ?? "" }).error
      ?.issues[0]?.message;
  return problem && `${field.label}: ${problem}`;
}

export function fileChoiceProblem(
  field: FileField,
  choice: FileChoice | undefined,
): string | undefined {
  if (choice?.status === "confirmed") return undefined;
  if (field.required && isImpossibleFileField(field))
    return `The organizer must correct ${field.label} first.`;
  if (choice) return `Decide what to attach for ${field.label}.`;
  return field.required ? `Choose a file for ${field.label}.` : undefined;
}

export function problemMessage(
  problem: FieldProblem | undefined,
  controlId: string,
): string | undefined {
  return problem?.controlId === controlId ? problem.message : undefined;
}

export function useFocusProblem(problem: FieldProblem | undefined) {
  useEffect(() => {
    if (problem) document.getElementById(problem.controlId)?.focus();
  }, [problem]);
}
