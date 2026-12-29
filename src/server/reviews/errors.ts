import { TRPCError } from "@trpc/server";

export type ReviewWriteError =
  | "invalid_assignment"
  | "not_found"
  | "persistence_failed"
  | "published_outcome_exists"
  | "reviewer_is_author"
  | "round_incomplete"
  | "round_not_closed"
  | "round_not_open"
  | "stale_outcome"
  | "stale_queue"
  | "stale_reopen"
  | "stale_review"
  | "stale_review_submission"
  | "stale_revocation"
  | "submission_closed";

const conflictMessages: Record<
  Exclude<ReviewWriteError, "not_found" | "persistence_failed">,
  string
> = {
  invalid_assignment: "Assign an active event reviewer to an active proposal.",
  published_outcome_exists:
    "A round with published outcomes cannot be reopened.",
  reviewer_is_author:
    "People listed on a proposal cannot review it. Choose another reviewer.",
  round_incomplete:
    "Some active assignments have no review of the current proposal. Confirm to close anyway.",
  round_not_closed: "Close the review round before publishing decisions.",
  round_not_open: "The review round must be open for this action.",
  stale_outcome:
    "This proposal or its outcome changed, so nothing was saved. Check the current version, then choose again.",
  stale_queue:
    "A selected proposal or outcome changed, so nothing was published. Check the current versions, then select them again.",
  stale_reopen:
    "The queued outcomes changed, so the round stayed closed. Check what reopening removes, then try again.",
  stale_review:
    "A newer review was saved somewhere else, so this one was not. Your draft is still here.",
  stale_review_submission:
    "The proposal changed while you were reviewing it, so nothing was saved. Your draft is still here.",
  stale_revocation:
    "This reviewer's work changed, so nothing was revoked. Check what revoking removes, then try again.",
  submission_closed:
    "This proposal is no longer available for a queued decision.",
};

export function reviewWriteFailure(error: ReviewWriteError): TRPCError {
  if (error === "not_found") {
    return new TRPCError({ code: "NOT_FOUND", message: "Event not found." });
  }
  if (error === "persistence_failed") {
    return new TRPCError({
      code: "INTERNAL_SERVER_ERROR",
      message: "The review workflow could not be saved.",
    });
  }
  return new TRPCError({ code: "CONFLICT", message: conflictMessages[error] });
}

// Drizzle wraps a single statement's failure, leaving the trigger's reason on the
// cause, but passes a batch's failure through as it is.
export function databaseErrorText(error: unknown): string {
  return error instanceof Error && error.cause !== undefined
    ? `${String(error)} ${databaseErrorText(error.cause)}`
    : String(error);
}

/** Answers a refused write with the first listed trigger or constraint its failure names. */
export function refusedWrite(
  error: unknown,
  reasons: ReadonlyArray<readonly [name: string, error: ReviewWriteError]>,
): { ok: false; error: ReviewWriteError } {
  const text = databaseErrorText(error);
  const reason = reasons.find(([name]) => text.includes(name));
  return { ok: false, error: reason?.[1] ?? "persistence_failed" };
}
