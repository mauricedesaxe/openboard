import { z } from "zod";

import {
  fileTypeLabels,
  MAX_STORED_FILE_MB,
  SUPPORTED_FILE_TYPES,
  supportedFileTypeSchema,
  usableFileTypes,
} from "./files";

export type CfpId = string & { readonly __brand: "CfpId" };
export type TrackId = string & { readonly __brand: "TrackId" };

const nameSchema = z
  .string()
  .trim()
  .min(2, "Enter at least 2 characters.")
  .max(120, "Enter no more than 120 characters.");

export const eventOptionNameSchema = nameSchema;

export const visibilityConditionSchema = z.object({
  fieldKey: z.string().min(1).max(64),
  equals: z.string().min(1).max(120),
});

const fieldBase = {
  key: z
    .string()
    .trim()
    .min(1)
    .max(64)
    .regex(
      /^[a-z][a-z0-9_]*$/,
      "Use lowercase letters, numbers, and underscores.",
    )
    .refine(
      (key) =>
        ![
          "abstract",
          "format",
          "proposed_speakers",
          "speaker_email",
          "speaker_name",
          "title",
          "track",
        ].includes(key),
      "Use a key that does not belong to a core proposal field.",
    ),
  label: nameSchema,
  required: z.boolean(),
  condition: visibilityConditionSchema.optional(),
};

const answerFieldBase = {
  ...fieldBase,
  // Off is stored only as an absent key. A stored `false` would differ from the
  // same question saved before this setting existed, and count as an edit.
  sharedWithReviewers: z.literal(true).optional(),
};

export const customFieldSchema = z.discriminatedUnion("type", [
  z.object({ ...answerFieldBase, type: z.literal("short_text") }),
  z.object({ ...answerFieldBase, type: z.literal("long_text") }),
  z.object({
    ...answerFieldBase,
    type: z.literal("single_select"),
    options: z
      .array(z.string().trim().min(1).max(120))
      .min(2)
      .max(30)
      .refine((options) => new Set(options).size === options.length, {
        message: "Use each option once.",
      }),
  }),
  z.object({
    ...fieldBase,
    type: z.literal("file"),
    acceptedTypes: z
      .array(
        z
          .string()
          .trim()
          .toLowerCase()
          .regex(
            /^[a-z0-9][a-z0-9!#$&^_.+-]*\/(?:[a-z0-9][a-z0-9!#$&^_.+-]*|\*)$/,
            "Use MIME types such as application/pdf or image/*.",
          ),
      )
      .min(1, "Choose at least one file type.")
      .max(20)
      .refine((types) => new Set(types).size === types.length, {
        message: "Use each accepted type once.",
      }),
    maxSizeMb: z.number().int().min(1).max(MAX_STORED_FILE_MB),
  }),
]);

export const customFieldsSchema = z
  .array(customFieldSchema)
  .max(30)
  .superRefine((fields, context) => {
    const priorFields = new Map<string, (typeof fields)[number]>();

    for (const [index, field] of fields.entries()) {
      if (priorFields.has(field.key)) {
        context.addIssue({
          code: "custom",
          message: "Use each field key once.",
          path: [index, "key"],
        });
      }

      if (field.condition) {
        const source = conditionSourceFields(fields, index).find(
          (candidate) => candidate.key === field.condition?.fieldKey,
        );
        if (!source) {
          context.addIssue({
            code: "custom",
            message: "Conditions must use an earlier single-select field.",
            path: [index, "condition", "fieldKey"],
          });
        } else if (!source.options.includes(field.condition.equals)) {
          context.addIssue({
            code: "custom",
            message: "The condition value must be one of the field options.",
            path: [index, "condition", "equals"],
          });
        }
      }

      priorFields.set(field.key, field);
    }
  });

export type CustomField = z.infer<typeof customFieldSchema>;

export function conditionSourceFields(fields: CustomField[], index: number) {
  return fields
    .slice(0, index)
    .filter(
      (field): field is Extract<CustomField, { type: "single_select" }> =>
        field.type === "single_select",
    );
}

export function nextCustomFieldKey(fields: CustomField[]): string {
  const keys = new Set(fields.map((field) => field.key));
  let index = 1;
  while (keys.has(`question_${index}`)) index += 1;
  return `question_${index}`;
}

export function removeCustomField(
  fields: CustomField[],
  index: number,
): CustomField[] {
  const removedKey = fields[index]?.key;
  return fields
    .filter((_, fieldIndex) => fieldIndex !== index)
    .map((field) =>
      removedKey && field.condition?.fieldKey === removedKey
        ? { ...field, condition: undefined }
        : field,
    );
}

export function visibleCustomFields(
  fields: CustomField[],
  answers: Record<string, string>,
): CustomField[] {
  const visibleKeys = new Set<string>();
  return fields.filter((field) => {
    const visible =
      !field.condition ||
      (visibleKeys.has(field.condition.fieldKey) &&
        answers[field.condition.fieldKey] === field.condition.equals);
    if (visible) visibleKeys.add(field.key);
    return visible;
  });
}

export type SharedAnswer = { key: string; label: string; answer: string };

/**
 * The typed and single-choice answers a reviewer may receive; the rest stay with
 * organizers. Uploaded files are not covered: reviewers always receive those.
 */
export function answersSharedWithReviewers(
  fields: CustomField[],
  answers: Record<string, string>,
): SharedAnswer[] {
  return visibleCustomFields(fields, answers).flatMap((field) => {
    const answer = answers[field.key];
    return field.type !== "file" && field.sharedWithReviewers && answer
      ? [{ key: field.key, label: field.label, answer }]
      : [];
  });
}

export type FileField = Extract<CustomField, { type: "file" }>;

export function customAnswerProblem(
  field: Exclude<CustomField, FileField>,
  value: string | undefined,
): string | undefined {
  const answer = value?.trim() ?? "";
  if (!answer) return field.required ? "Answer this question." : undefined;
  if (field.type === "single_select" && !field.options.includes(answer))
    return "Choose one of the listed options.";
  return undefined;
}

export function isImpossibleFileField(field: CustomField): boolean {
  return (
    field.type === "file" && usableFileTypes(field.acceptedTypes).length === 0
  );
}

/**
 * Decides which edits a sealed form still takes. A question that already
 * accepts something keeps exactly those types, because proposals may hold such
 * files; one that accepts nothing storable can only gain types.
 */
export function isFileTypeCorrection(
  stored: CustomField[],
  proposed: CustomField[],
): boolean {
  return (
    stored.length === proposed.length &&
    stored.every((field, index) => {
      const next = proposed[index];
      if (field.type !== "file" || next?.type !== "file")
        return JSON.stringify(field) === JSON.stringify(next);
      const usable = usableFileTypes(field.acceptedTypes);
      const sameQuestion =
        JSON.stringify({ ...field, acceptedTypes: next.acceptedTypes }) ===
        JSON.stringify(next);
      return (
        sameQuestion &&
        (usable.length === 0 ||
          (usable.length === next.acceptedTypes.length &&
            usable.every((type) => next.acceptedTypes.includes(type))))
      );
    })
  );
}

const cfpDefinitionInputFieldsSchema = customFieldsSchema.superRefine(
  (fields, context) => {
    for (const [index, field] of fields.entries()) {
      if (
        field.type === "file" &&
        !z.array(supportedFileTypeSchema).safeParse(field.acceptedTypes).success
      ) {
        context.addIssue({
          code: "custom",
          message: `Choose from ${fileTypeLabels(SUPPORTED_FILE_TYPES)}. OpenBoard cannot accept other file types.`,
          path: [index, "acceptedTypes"],
        });
      }
    }
  },
);

export const cfpDefinitionInputSchema = z.object({
  name: nameSchema,
  deadline: z.iso.datetime({ offset: true }),
  formats: z
    .array(z.string().trim().min(1).max(80))
    .min(1)
    .max(20)
    .refine((formats) => new Set(formats).size === formats.length, {
      message: "Use each format once.",
    }),
  customFields: cfpDefinitionInputFieldsSchema,
});

export type CfpDefinitionInput = z.infer<typeof cfpDefinitionInputSchema>;

export const existingCfpDefinitionInputSchema = cfpDefinitionInputSchema.extend(
  {
    expectedDeadline: z.iso.datetime({ offset: true }),
    /** Absent only from a page loaded before revisions were introduced. */
    expectedRevision: z.number().int().positive().optional(),
  },
);

export type ExistingCfpDefinitionInput = z.infer<
  typeof existingCfpDefinitionInputSchema
>;

export const cfpStatusSchema = z.enum(["draft", "open"]);

export const cfpSchema = cfpDefinitionInputSchema.extend({
  customFields: customFieldsSchema,
  id: z.string().transform(
    // Only names the kind of id; every write looks the call up by it.
    (value) => value as CfpId,
  ),
  status: cfpStatusSchema,
  revision: z.number().int().positive(),
  structureLocked: z.boolean(),
});

export type Cfp = z.infer<typeof cfpSchema>;

export const cfpFormContractSchema = z.object({
  event: z.object({
    name: z.string(),
    slug: z.string(),
    startsOn: z.iso.date(),
    endsOn: z.iso.date(),
    timezone: z.string(),
  }),
  cfpId: z.string().transform(
    // Only names the kind of id; submitting looks the call up by it.
    (value) => value as CfpId,
  ),
  formRevision: z.number().int().positive(),
  name: z.string(),
  deadline: z.iso.datetime({ offset: true }),
  coreFields: z.object({
    title: z.object({ required: z.literal(true) }),
    abstract: z.object({ required: z.literal(true) }),
    format: z.object({ required: z.literal(true) }),
    track: z.object({ required: z.literal(true) }),
    proposedSpeakers: z.object({ required: z.literal(true) }),
  }),
  formats: z.array(z.string()),
  tracks: z.array(
    z.object({
      id: z.string().transform(
        // Only names the kind of id; submitting checks that the track exists.
        (value) => value as TrackId,
      ),
      name: z.string(),
    }),
  ),
  customFields: customFieldsSchema,
});

export type CfpFormContract = z.infer<typeof cfpFormContractSchema>;
