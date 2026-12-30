import { useMutation } from "@tanstack/react-query";
import { useState } from "react";

import type {
  AssignmentPlan,
  AssignmentRequest,
} from "../shared/assignment-plans";

import { useTRPC } from "./trpc";

type PlanPreview = {
  request: AssignmentRequest;
  plan: AssignmentPlan;
  reviewers: Record<string, string>;
  proposals: Record<string, string>;
};

/** Previews an assignment plan and, once confirmed, saves exactly what was previewed. */
export function useAssignmentPlan(slug: string, refresh: () => Promise<void>) {
  const trpc = useTRPC();
  const [shown, setShown] = useState<PlanPreview>();
  const [ticked, setTicked] = useState<ReadonlySet<string>>(new Set());
  const preview = useMutation(
    trpc.reviews.previewAssignmentPlan.mutationOptions({ onError: refresh }),
  );
  const save = useMutation(
    trpc.reviews.saveAssignmentPlan.mutationOptions({
      onError: refresh,
      onSuccess: async (_result, { request }) => {
        if (request.kind === "ticked") setTicked(new Set());
        await refresh();
      },
    }),
  );
  return {
    busy: preview.isPending || save.isPending,
    previewError: preview.error?.message,
    preview: (request: AssignmentRequest) =>
      preview.mutate(
        { slug, request },
        { onSuccess: (result) => setShown({ ...result, request }) },
      ),
    shown,
    dismiss: () => setShown(undefined),
    confirm: () => {
      if (!shown) return;
      save.mutate({ slug, request: shown.request, plan: shown.plan });
    },
    ticked,
    tick: (submissionId: string, selected: boolean) =>
      setTicked((current) => {
        const next = new Set(current);
        if (selected) next.add(submissionId);
        else next.delete(submissionId);
        return next;
      }),
    clearTicks: () => setTicked(new Set()),
  };
}

export type AssignmentPlanState = ReturnType<typeof useAssignmentPlan>;
