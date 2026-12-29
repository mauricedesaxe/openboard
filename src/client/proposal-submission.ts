import { useMutation, useQueryClient } from "@tanstack/react-query";
import { TRPCClientError } from "@trpc/client";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import type { AppRouter } from "../server/trpc";
import { visibleCustomFields, type CfpFormContract } from "../shared/cfps";
import {
  proposalContentSchema,
  type ProposalContent,
  type SubmissionId,
} from "../shared/submissions";

import { fileUpload } from "./browser-files";
import { trackBrowserEvent } from "./browser-telemetry";
import { useCodeRequest } from "./code-request";
import { fileToSend } from "./file-choices";
import { useIdentityNavigate } from "./identity";
import { browserDraftStores } from "./proposal-arrival";
import {
  submitterEmail,
  type DraftScope,
  type KeptDraft,
} from "./proposal-draft-store";
import { startProposalReturn } from "./proposal-drafts";
import {
  loadProposalFiles,
  type LocalProposalFile,
} from "./proposal-file-store";
import { proposalStepProblem } from "./proposal-form";
import { answersForm, draftForForm } from "./proposal-form-changes";
import {
  forgetDraft,
  type KeptProposal,
  type PublicCfp,
} from "./proposal-form-state";
import { useTRPC, useTRPCClient } from "./trpc";

type HeldFiles = Record<string, LocalProposalFile>;

export const publicCfpSteps = [
  "Proposal",
  "Speakers",
  "Event questions",
] as const;

export function useProposalSubmission({
  cfp,
  kept,
  onAccountChanged,
  scope,
  submitOnOpen,
}: {
  cfp: PublicCfp;
  kept: KeptProposal;
  onAccountChanged: () => void;
  scope: DraftScope;
  submitOnOpen: boolean;
}) {
  const send = useSendProposal(cfp, scope);
  const openReceipt = useOpenReceipt();
  const reviewChangedForm = useChangedForm(cfp, kept, scope);
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState<string>();
  const [recorded, setRecorded] = useState<{
    draftId: string;
    submissionId: SubmissionId;
  }>();
  const returnStarted = useRef(false);

  async function submit() {
    setError(undefined);
    if (openFirstProblem(kept, cfp)) return;
    const submitted = reviewedDraft(kept);
    setSubmitting(true);
    try {
      const result = await send(
        submitted,
        kept.files.currentFiles(),
        (fileAnswers) => {
          kept.updateDraft((current) => ({ ...current, fileAnswers }));
        },
      );
      if (result.outcome === "different_request") {
        setRecorded({
          draftId: submitted.clientDraftId,
          submissionId: result.submissionId,
        });
        return;
      }
      trackBrowserEvent("proposal_submitted");
      await forgetDraft(scope, submitted);
      await openReceipt(result);
    } catch (failure) {
      if (isAccountChange(failure)) onAccountChanged();
      else if (await reviewChangedForm()) return;
      setError(
        failure instanceof Error
          ? failure.message
          : "The proposal could not be submitted. Try again.",
      );
    } finally {
      setSubmitting(false);
    }
  }

  const finishSignInReturn = useEffectEvent(() => void submit());
  useEffect(() => {
    if (!submitOnOpen || returnStarted.current) return;
    returnStarted.current = true;
    finishSignInReturn();
  }, [submitOnOpen]);

  async function submitSeparately() {
    await kept.separate();
    await submit();
  }

  return {
    error,
    recordedElsewhere:
      recorded?.draftId === kept.draft.clientDraftId
        ? recorded.submissionId
        : undefined,
    submit,
    submitSeparately,
    submitting,
  };
}

export function useProposalSignIn(
  cfp: PublicCfp,
  kept: KeptProposal,
  scope: DraftScope,
) {
  const navigate = useIdentityNavigate();
  const request = useCodeRequest();
  const [checkingFiles, setCheckingFiles] = useState(false);
  const [error, setError] = useState<string>();

  async function requestCode() {
    setError(undefined);
    if (openFirstProblem(kept, cfp)) return;
    // Set before the first await, so nothing can be changed behind the check.
    setCheckingFiles(true);
    const unsaved = await listUnsavedFiles(kept.currentDraft(), cfp);
    setCheckingFiles(false);
    if (unsaved[0]) {
      for (const { key } of unsaved) kept.files.flagUnsaved(key);
      return kept.setProblem({
        controlId: unsaved[0].key,
        message: `${unsaved[0].label}: This file is not saved yet.`,
      });
    }
    const { draft, persisted } = kept.updateDraft((current) => ({
      ...current,
      formReview: undefined,
    }));
    if (!persisted) {
      return setError(
        "This browser could not save your proposal, so signing in would lose it. Free some browser storage or use another browser, then try again.",
      );
    }
    if (!(await request.send(submitterEmail(draft)))) return;
    const query = new URLSearchParams({
      returnTo: `/events/${scope.slug}/cfp`,
      proposal: startProposalReturn(browserDraftStores(), scope, draft),
    });
    navigate(`/sign-in?${query.toString()}`);
  }

  return { checkingFiles, error, request, requestCode };
}

function useSendProposal(cfp: PublicCfp, { slug, viewer }: DraftScope) {
  const trpc = useTRPC();
  const submit = useMutation(trpc.submissions.submit.mutationOptions());
  const uploadFile = useMutation(trpc.submissions.uploadFile.mutationOptions());

  return async (
    submitted: KeptDraft,
    files: HeldFiles,
    onUploaded: (fileAnswers: KeptDraft["fileAnswers"]) => void,
  ) => {
    if (!viewer) throw new Error("Sign in before submitting the proposal.");
    const request = {
      slug,
      cfpId: cfp.cfpId,
      clientDraftId: submitted.clientDraftId,
      draftOwnerUserId: viewer.id,
    };
    requireContent(submitted, submitted.fileAnswers);
    const fileAnswers: KeptDraft["fileAnswers"] = {};
    for (const field of visibleCustomFields(
      cfp.customFields,
      submitted.customAnswers,
    )) {
      if (field.type !== "file" || !submitted.fileChoices?.[field.key]) {
        continue;
      }
      // A file already uploaded keeps its id, so a retry sends the request it first sent.
      const uploaded = submitted.fileAnswers[field.key];
      if (uploaded) {
        fileAnswers[field.key] = uploaded;
        continue;
      }
      const chosen = fileToSend(submitted, files, field.key);
      if (chosen?.from !== "browser") {
        throw new Error(
          `${field.label}: The attached file is no longer available. Choose it again.`,
        );
      }
      const saved = await uploadFile.mutateAsync({
        ...request,
        fieldKey: field.key,
        customAnswers: submitted.customAnswers,
        ...fileUpload(chosen.file),
      });
      fileAnswers[field.key] = saved.id;
    }
    const content = requireContent(submitted, fileAnswers);
    onUploaded(fileAnswers);
    return submit.mutateAsync({
      ...request,
      formRevision: cfp.formRevision,
      ...content,
    });
  };
}

function openFirstProblem(kept: KeptProposal, cfp: CfpFormContract): boolean {
  const draft = kept.currentDraft();
  for (const step of publicCfpSteps.keys()) {
    const problem = proposalStepProblem(step, cfp, draft);
    if (!problem) continue;
    kept.updateDraft((current) => ({ ...current, step }));
    kept.setProblem(problem);
    return true;
  }
  return false;
}

// Submitting says that the applicant has checked the changed form.
function reviewedDraft(kept: KeptProposal): KeptDraft {
  if (kept.currentDraft().formReview) {
    kept.updateDraft((current) => ({ ...current, formReview: undefined }));
  }
  return kept.currentDraft();
}

async function listUnsavedFiles(draft: KeptDraft, cfp: CfpFormContract) {
  const stored = await loadProposalFiles(draft.clientDraftId).catch(
    (): HeldFiles => ({}),
  );
  return visibleCustomFields(cfp.customFields, draft.customAnswers).filter(
    ({ key }) => {
      const choice = draft.fileChoices?.[key];
      return (
        choice?.status === "confirmed" &&
        !draft.fileAnswers[key] &&
        stored[key]?.uploadId !== choice.uploadId
      );
    },
  );
}

/** After a refusal, shows the applicant what changed in the form; false when nothing did. */
function useChangedForm(
  cfp: PublicCfp,
  kept: KeptProposal,
  { slug }: DraftScope,
) {
  const trpc = useTRPC();
  const trpcClient = useTRPCClient();
  const queryClient = useQueryClient();
  return async () => {
    const latest = await trpcClient.cfps.publicByEventSlug
      .query({ slug })
      .catch(() => undefined);
    // Another call keeps its own drafts, so this one's answers stay on screen.
    if (latest?.cfpId !== cfp.cfpId) return false;
    queryClient.setQueryData(
      trpc.cfps.publicByEventSlug.queryKey({ slug }),
      latest,
    );
    if (answersForm(kept.currentDraft(), latest)) return false;
    kept.updateDraft((current) => draftForForm(current, latest));
    return true;
  };
}

function useOpenReceipt() {
  const navigate = useIdentityNavigate();
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return async (receipt: {
    id: SubmissionId;
    event: { slug: string };
    invitationDeliveryFailed: boolean;
  }) => {
    await queryClient.invalidateQueries(trpc.submissions.list.queryFilter());
    await queryClient.invalidateQueries(
      trpc.reviews.organizerBoard.queryFilter({ slug: receipt.event.slug }),
    );
    const deliveryQuery = receipt.invitationDeliveryFailed
      ? "?invitationDelivery=failed"
      : "";
    navigate(`/submissions/${receipt.id}${deliveryQuery}`);
  };
}

function requireContent(
  draft: KeptDraft,
  fileAnswers: KeptDraft["fileAnswers"],
): ProposalContent {
  const parsed = parseProposal(draft, fileAnswers);
  if (parsed.error !== undefined) throw new Error(parsed.error);
  return parsed.content;
}

function parseProposal(
  { coreAnswers: core, customAnswers }: KeptDraft,
  fileAnswers: KeptDraft["fileAnswers"],
): { content: ProposalContent; error?: never } | { error: string } {
  const parsed = proposalContentSchema.safeParse({
    title: core.title,
    abstract: core.abstract,
    format: core.format,
    trackId: core.track,
    proposedSpeakers: [{ name: core.speakerName, email: core.speakerEmail }],
    customAnswers,
    fileAnswers,
  });
  return parsed.success
    ? { content: parsed.data }
    : {
        error:
          parsed.error.issues[0]?.message ??
          "Check the proposal before submitting.",
      };
}

function isAccountChange(error: unknown): boolean {
  return (
    error instanceof TRPCClientError &&
    // This client only ever calls the AppRouter, so its errors carry that router's shape.
    (error as TRPCClientError<AppRouter>).data?.code === "PRECONDITION_FAILED"
  );
}
