import { z } from "zod";

import { submissionIdSchema } from "./submissions";

export type ReviewerAssignmentId = string & {
  readonly __brand: "ReviewerAssignmentId";
};

export const reviewerAssignmentIdSchema = z
  .uuid()
  .transform((value) => value as ReviewerAssignmentId);
export const reviewScoreSchema = z.number().int().min(1).max(5);
export const decisionQueueStatusSchema = z.enum([
  "pending",
  "accept_queued",
  "decline_queued",
]);
export const queuedDecisionStatusSchema = z.enum([
  "accept_queued",
  "decline_queued",
]);

export const NO_SAVED_REVIEW = 0;

const recordRevisionSchema = z.number().int().nonnegative();
const submissionRevisionSchema = z.number().int().positive();

export const saveReviewSchema = z.object({
  assignmentId: reviewerAssignmentIdSchema,
  expectedRevision: recordRevisionSchema,
  expectedSubmissionRevision: submissionRevisionSchema,
  score: reviewScoreSchema,
  comment: z.string().trim().max(5_000).nullable(),
});

export type SaveReviewInput = z.infer<typeof saveReviewSchema>;

export const queueDecisionSchema = z.object({
  slug: z.string().min(1),
  submissionId: submissionIdSchema,
  status: decisionQueueStatusSchema,
  expectedRevision: recordRevisionSchema,
  expectedSubmissionRevision: submissionRevisionSchema,
});

export type QueueDecisionInput = z.infer<typeof queueDecisionSchema>;

export const reopenReviewRoundSchema = z.object({
  slug: z.string().min(1),
  explainedOutcomes: z.array(
    z.object({
      submissionId: submissionIdSchema,
      revision: recordRevisionSchema,
    }),
  ),
});

export type ReopenReviewRoundInput = z.infer<typeof reopenReviewRoundSchema>;

export const revokeAssignmentSchema = z.object({
  slug: z.string().min(1),
  assignmentId: reviewerAssignmentIdSchema,
  expectedRevision: recordRevisionSchema,
});

export type RevokeAssignmentInput = z.infer<typeof revokeAssignmentSchema>;

export const decisionPublicationSchema = z.object({
  slug: z.string().min(1),
  selections: z
    .array(
      z.object({
        submissionId: submissionIdSchema,
        expectedStatus: queuedDecisionStatusSchema,
        expectedRevision: recordRevisionSchema,
        expectedSubmissionRevision: submissionRevisionSchema,
      }),
    )
    .min(1)
    .refine(
      (selections) =>
        new Set(selections.map((selection) => selection.submissionId)).size ===
        selections.length,
      "Select each proposal once.",
    ),
});

export type DecisionPublicationInput = z.infer<
  typeof decisionPublicationSchema
>;
