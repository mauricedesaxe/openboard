import {
  hashKey,
  useMutationState,
  type MutationKey,
} from "@tanstack/react-query";
import { useEffect, useState } from "react";

import { MutationStatus } from "./MutationStatus";
import { useTRPC } from "./trpc";

export type ReviewPageMode =
  "overview" | "assignments" | "decisions" | "my-reviews";

export function ReviewMutationStatus({ mode }: { mode: ReviewPageMode }) {
  const trpc = useTRPC();
  const mutationStatus = useReviewMutationStatus([
    {
      mutationKey: trpc.reviews.openRound.mutationKey(),
      success: "Reviewing opened",
    },
    {
      mutationKey: trpc.reviews.closeRound.mutationKey(),
      success: "Reviewing closed",
    },
    {
      mutationKey: trpc.reviews.reopenRound.mutationKey(),
      success: "Round reopened",
    },
    {
      mutationKey: trpc.reviews.assign.mutationKey(),
      success: "Reviewer assigned",
    },
    {
      mutationKey: trpc.reviews.saveAssignmentPlan.mutationKey(),
      refusalShownIn: "assignments",
      success: "Reviewers assigned",
    },
    {
      mutationKey: trpc.reviews.revokeAssignment.mutationKey(),
      success: "Assignment revoked",
    },
    {
      mutationKey: trpc.decisions.queue.mutationKey(),
      success: "Outcome queued",
    },
    {
      mutationKey: trpc.decisions.publish.mutationKey(),
      success: "Decisions published",
    },
    {
      mutationKey: trpc.reviews.save.mutationKey(),
      success: "Review saved",
    },
  ]);
  return (
    <MutationStatus
      error={
        mutationStatus.refusalShownIn === mode
          ? undefined
          : mutationStatus.error
      }
      success={mutationStatus.success}
    />
  );
}

function useReviewMutationStatus(
  entries: Array<{
    mutationKey: MutationKey;
    success: string;
    /** The page that shows this refusal beside its own control. */
    refusalShownIn?: ReviewPageMode;
  }>,
): {
  error?: string;
  refusalShownIn?: ReviewPageMode | undefined;
  success?: string;
} {
  const [mountedAt] = useState(Date.now);
  const [expiredAttempt, setExpiredAttempt] = useState<number>();
  const attempts = useMutationState<{
    mutationKey: MutationKey;
    status: "idle" | "pending" | "success" | "error";
    submittedAt: number;
    error: string | null;
  }>({
    filters: {
      predicate: (mutation) =>
        entries.some(
          (entry) =>
            hashKey(entry.mutationKey) ===
            hashKey(mutation.options.mutationKey ?? []),
        ),
    },
    select: (mutation) => ({
      mutationKey: mutation.options.mutationKey ?? [],
      status: mutation.state.status,
      submittedAt: mutation.state.submittedAt,
      error:
        mutation.state.error instanceof Error
          ? mutation.state.error.message
          : null,
    }),
  });
  const latest = attempts
    .filter((attempt) => attempt.submittedAt >= mountedAt)
    .toSorted((left, right) => right.submittedAt - left.submittedAt)[0];
  const entry = latest
    ? entries.find(
        (candidate) =>
          hashKey(candidate.mutationKey) === hashKey(latest.mutationKey),
      )
    : undefined;
  useEffect(() => {
    if (latest?.status !== "success") return;
    const timer = window.setTimeout(
      () => setExpiredAttempt(latest.submittedAt),
      4_000,
    );
    return () => window.clearTimeout(timer);
  }, [latest]);
  if (latest?.status === "error") {
    return {
      error: latest.error ?? "The action could not be completed.",
      refusalShownIn: entry?.refusalShownIn,
    };
  }
  return latest?.status === "success" &&
    latest.submittedAt !== expiredAttempt &&
    entry
    ? { success: entry.success }
    : {};
}
