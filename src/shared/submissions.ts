import { z } from "zod";

import { customFieldsSchema, type CfpId, type TrackId } from "./cfps";
import type { InvitationId } from "./event-team";
import {
  storedFileIdSchema,
  storedFileSchema,
  storedFileUploadSchema,
} from "./files";

export type SubmissionId = string & { readonly __brand: "SubmissionId" };
export type SubmissionSpeakerId = string & {
  readonly __brand: "SubmissionSpeakerId";
};

export const submissionIdSchema = z
  .uuid()
  .transform((value) => value as SubmissionId);

export const submissionSpeakerIdSchema = z
  .uuid()
  .transform((value) => value as SubmissionSpeakerId);

export const proposedSpeakerInputSchema = z.object({
  name: z
    .string()
    .trim()
    .min(2, "Enter at least 2 characters.")
    .max(120, "Enter no more than 120 characters."),
  email: z
    .email("Enter a complete email address.")
    .transform((email) => email.trim().toLowerCase()),
});

export const proposalAnswersSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9_]*$/),
  z.string().max(20_000, "Enter no more than 20,000 characters."),
);

export const proposalFileAnswersSchema = z.record(
  z.string().regex(/^[a-z][a-z0-9_]*$/),
  storedFileIdSchema,
);

export const trackIdSchema = z.uuid("Choose a track.").transform(
  // Only names the kind of id; submitting checks that the track exists.
  (value) => value as TrackId,
);

export const proposalContentSchema = z.object({
  title: z
    .string()
    .trim()
    .min(2, "Enter at least 2 characters.")
    .max(200, "Enter no more than 200 characters."),
  abstract: z
    .string()
    .trim()
    .min(10, "Enter at least 10 characters.")
    .max(10_000, "Enter no more than 10,000 characters."),
  format: z.string().trim().min(1, "Choose a format.").max(80),
  trackId: trackIdSchema,
  proposedSpeakers: z
    .array(proposedSpeakerInputSchema)
    .min(1)
    .max(20)
    .refine(
      (speakers) =>
        new Set(speakers.map(({ email }) => email)).size === speakers.length,
      "Use each proposed-speaker email once.",
    ),
  customAnswers: proposalAnswersSchema,
  fileAnswers: proposalFileAnswersSchema.default({}),
});

// Optional so that a page loaded before this field existed gets an instruction to reload, not a
// validation dump. The server refuses the write without it.
const draftOwnerUserIdSchema = z.string().min(1).optional();

export const submitProposalSchema = proposalContentSchema.extend({
  slug: z.string().min(1),
  cfpId: z.uuid().transform((value) => value as CfpId),
  clientDraftId: z.uuid(),
  /** Absent only from a page loaded before revisions were introduced. */
  formRevision: z.number().int().positive().optional(),
  draftOwnerUserId: draftOwnerUserIdSchema,
});

export type ProposalContent = z.infer<typeof proposalContentSchema>;
export const proposalUpdateSchema = proposalContentSchema
  .omit({
    proposedSpeakers: true,
  })
  .extend({ expectedRevision: z.number().int().positive() });
export type ProposalUpdate = z.infer<typeof proposalUpdateSchema>;
export type SubmitProposalInput = z.infer<typeof submitProposalSchema>;

export const addSubmissionSpeakerSchema = proposedSpeakerInputSchema.extend({
  submissionId: submissionIdSchema,
});

export const removeSubmissionSpeakerSchema = z.object({
  submissionId: submissionIdSchema,
  speakerId: submissionSpeakerIdSchema,
});

export const resendSubmissionSpeakerInvitationSchema =
  removeSubmissionSpeakerSchema;

export const replaceSubmissionSpeakerInvitationSchema =
  removeSubmissionSpeakerSchema.extend({
    replacesInvitationId: z.uuid().transform((value) => value as InvitationId),
  });

const reviewedAnswerSchema = z.object({
  label: z.string(),
  answer: z.string().optional(),
});

const proposalFormReviewSchema = z.object({
  cleared: z.array(reviewedAnswerSchema),
  removed: z.array(reviewedAnswerSchema),
  added: z.array(z.string()),
  reworded: z.array(z.object({ from: z.string(), to: z.string() })),
});

export type ProposalFormReview = z.infer<typeof proposalFormReviewSchema>;

const confirmedFileSchema = z.object({
  uploadId: z.uuid(),
  fileName: z.string(),
});

/**
 * The applicant's last word on one file question. It is saved beside the
 * answers, apart from the bytes, so a reload can tell a lost file from none.
 */
export const fileChoiceSchema = z.discriminatedUnion("status", [
  confirmedFileSchema.extend({ status: z.literal("confirmed") }),
  z.object({
    status: z.literal("unresolved"),
    fileName: z.string(),
    reason: z.enum(["type", "size", "content", "unreadable", "missing"]),
    previous: confirmedFileSchema.optional(),
  }),
]);

export type FileChoice = z.infer<typeof fileChoiceSchema>;

export const proposalDraftSchema = z.object({
  clientDraftId: z.uuid(),
  form: z
    .object({
      cfpId: z.string(),
      formRevision: z.number().int().positive(),
      questions: z.array(
        z.object({
          key: z.string(),
          label: z.string(),
          type: z.enum(["short_text", "long_text", "single_select", "file"]),
        }),
      ),
    })
    .optional(),
  formReview: proposalFormReviewSchema.optional(),
  step: z.number().int().min(0).max(2),
  coreAnswers: z.object({
    abstract: z.string(),
    format: z.string(),
    speakerEmail: z.string(),
    speakerName: z.string(),
    title: z.string(),
    track: z.string(),
  }),
  customAnswers: z.record(z.string(), z.string()),
  fileAnswers: proposalFileAnswersSchema.default({}),
  // Absent only in drafts saved before choices were recorded.
  fileChoices: z.record(z.string(), fileChoiceSchema).optional(),
});

export type ProposalDraft = z.infer<typeof proposalDraftSchema>;

export const submissionSchema = z.object({
  id: submissionIdSchema,
  status: z.enum(["active", "withdrawn"]),
  revision: z.number().int().positive(),
  event: z.object({ name: z.string(), slug: z.string() }),
  cfp: z.object({
    id: z.string().transform((value) => value as CfpId),
    name: z.string(),
  }),
  title: z.string(),
  abstract: z.string(),
  format: z.string(),
  track: z.object({
    id: z.string().transform((value) => value as TrackId),
    name: z.string(),
  }),
  form: z.object({
    deadline: z.iso.datetime({ offset: true }),
    formats: z.array(z.string()),
    tracks: z.array(
      z.object({
        id: z.string().transform((value) => value as TrackId),
        name: z.string(),
        archived: z.boolean(),
      }),
    ),
    customFields: customFieldsSchema,
  }),
  proposedSpeakers: z.array(
    z.object({
      id: submissionSpeakerIdSchema,
      name: z.string(),
      email: z.email().nullable(),
      claimed: z.boolean(),
      invitation: z
        .object({
          id: z.string(),
          status: z.enum(["pending", "accepted", "declined", "revoked"]),
          expiresAt: z.iso.datetime({ offset: true }),
          usable: z.boolean(),
        })
        .nullable(),
    }),
  ),
  customAnswers: proposalAnswersSchema,
  fileAnswers: z.record(z.string(), storedFileSchema),
  decision: z.object({
    status: z.enum(["pending", "accepted", "declined"]),
  }),
  confirmation: z.object({ status: z.literal("recorded") }),
  permissions: z.object({
    canEdit: z.boolean(),
    canManageSpeakers: z.boolean(),
    canWithdraw: z.boolean(),
  }),
});

export type Submission = z.infer<typeof submissionSchema>;

export const uploadProposalFileSchema = storedFileUploadSchema.extend({
  slug: z.string().min(1),
  cfpId: z.string().transform((value) => value as CfpId),
  clientDraftId: z.uuid(),
  draftOwnerUserId: draftOwnerUserIdSchema,
  uploadId: z.uuid(),
  fieldKey: z.string().regex(/^[a-z][a-z0-9_]*$/),
  customAnswers: proposalAnswersSchema,
});

export type UploadProposalFileInput = z.infer<typeof uploadProposalFileSchema>;
