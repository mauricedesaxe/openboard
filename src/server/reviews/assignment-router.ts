import { z } from "zod";

import {
  previewAssignmentPlanSchema,
  saveAssignmentPlanSchema,
} from "../../shared/assignment-plans";
import { eventInputSchema, type UserId } from "../../shared/events";
import { revokeAssignmentSchema } from "../../shared/reviews";
import { submissionIdSchema } from "../../shared/submissions";
import { authenticatedProcedure } from "../trpc-setup";

import { previewAssignmentPlan, saveAssignmentPlan } from "./bulk-assignment";
import { reviewWriteFailure, type ReviewWriteError } from "./errors";
import { assignReviewer, revokeReviewerAssignment } from "./repository";

const assignReviewerSchema = z.object({
  slug: eventInputSchema.shape.slug,
  submissionId: submissionIdSchema,
  reviewerUserId: z
    .string()
    .min(1)
    .transform(
      // Only names the kind of id; assigning checks that the person reviews here.
      (value) => value as UserId,
    ),
});

async function valueOrFailure<Value>(
  outcome: Promise<
    { ok: true; value: Value } | { ok: false; error: ReviewWriteError }
  >,
) {
  const result = await outcome;
  if (!result.ok) throw reviewWriteFailure(result.error);
  return result.value;
}

export const assignmentProcedures = {
  assign: authenticatedProcedure
    .input(assignReviewerSchema)
    .mutation(({ ctx, input: { slug, submissionId, reviewerUserId } }) =>
      valueOrFailure(
        assignReviewer(
          ctx.database,
          ctx.userId,
          slug,
          submissionId,
          reviewerUserId,
        ),
      ),
    ),
  // A mutation although it stores nothing: ticked ids can outgrow a query's address.
  previewAssignmentPlan: authenticatedProcedure
    .input(previewAssignmentPlanSchema)
    .mutation(({ ctx, input }) =>
      valueOrFailure(previewAssignmentPlan(ctx.database, ctx.userId, input)),
    ),
  saveAssignmentPlan: authenticatedProcedure
    .input(saveAssignmentPlanSchema)
    .mutation(({ ctx, input }) =>
      valueOrFailure(saveAssignmentPlan(ctx.database, ctx.userId, input)),
    ),
  revokeAssignment: authenticatedProcedure
    .input(revokeAssignmentSchema)
    .mutation(({ ctx, input }) =>
      valueOrFailure(revokeReviewerAssignment(ctx.database, ctx.userId, input)),
    ),
};
