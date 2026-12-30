import { z } from "zod";

import type { UserId } from "./events";
import { submissionIdSchema, trackIdSchema } from "./submissions";

export const MAX_REVIEWS_PER_PROPOSAL = 20;

const reviewerIdSchema = z
  .string()
  .min(1)
  .transform(
    // Only names the kind of id; planning checks that the person reviews here.
    (value) => value as UserId,
  );
const slugSchema = z.string().min(1);

function once<T>(ids: T[]) {
  return new Set(ids).size === ids.length;
}

const evenRequestSchema = z.object({
  kind: z.literal("even"),
  reviewerUserIds: z
    .array(reviewerIdSchema)
    .min(1)
    .refine(once, "Choose each reviewer once."),
  reviewsPerProposal: z.number().int().min(1).max(MAX_REVIEWS_PER_PROPOSAL),
  trackId: trackIdSchema.nullable(),
});

const tickedRequestSchema = z.object({
  kind: z.literal("ticked"),
  reviewerUserId: reviewerIdSchema,
  submissionIds: z
    .array(submissionIdSchema)
    .min(1)
    .refine(once, "Tick each proposal once."),
});

const assignmentRequestSchema = z.discriminatedUnion("kind", [
  evenRequestSchema,
  tickedRequestSchema,
]);

export type EvenAssignmentRequest = z.infer<typeof evenRequestSchema>;
export type TickedAssignmentRequest = z.infer<typeof tickedRequestSchema>;
export type AssignmentRequest = z.infer<typeof assignmentRequestSchema>;

const countSchema = z.number().int().nonnegative();

const assignmentPlanSchema = z.object({
  assignments: z
    .array(
      z.object({
        submissionId: submissionIdSchema,
        reviewerUserId: reviewerIdSchema,
      }),
    )
    .min(1),
  /** Each chosen reviewer's assignments in this round before the plan, and what it adds. */
  reviewers: z.array(
    z.object({
      reviewerUserId: reviewerIdSchema,
      before: countSchema,
      added: countSchema,
    }),
  ),
  /** Proposals that end with fewer reviewers than an even plan asks for. */
  short: z.array(
    z.object({ submissionId: submissionIdSchema, reviewers: countSchema }),
  ),
  /** Ticked proposals the reviewer is not assigned to. */
  skipped: z.array(
    z.object({
      submissionId: submissionIdSchema,
      reason: z.enum(["author", "already_assigned", "unavailable"]),
    }),
  ),
});

export type AssignmentPlan = z.infer<typeof assignmentPlanSchema>;

export const previewAssignmentPlanSchema = z.object({
  slug: slugSchema,
  request: assignmentRequestSchema,
});

export const saveAssignmentPlanSchema = previewAssignmentPlanSchema.extend({
  plan: assignmentPlanSchema,
});

export type PreviewAssignmentPlanInput = z.infer<
  typeof previewAssignmentPlanSchema
>;
export type SaveAssignmentPlanInput = z.infer<typeof saveAssignmentPlanSchema>;
