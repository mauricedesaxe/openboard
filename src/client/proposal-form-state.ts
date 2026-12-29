import type { inferRouterOutputs } from "@trpc/server";
import { useRef, useState } from "react";
import { useLocation } from "react-router";

import type { AppRouter } from "../server/trpc";

import {
  changeFileChoice,
  refuseMismatchedFiles,
  restoreProposalFiles,
} from "./file-choices";
import { useIdentityNavigate } from "./identity";
import {
  browserDraftStores,
  proposalArrivalSchema,
  type ProposalArrival,
} from "./proposal-arrival";
import { type DraftScope, type KeptDraft } from "./proposal-draft-store";
import {
  isOvertaken,
  keepSeparateDraft,
  removeDraftVersion,
  renameCopied,
  saveDraft,
  type OpenedDraft,
  type SavedDraft,
} from "./proposal-drafts";
import {
  deleteProposalFiles,
  proposalFileStore,
  type LocalProposalFile,
  type ProposalFileStore,
} from "./proposal-file-store";
import type { FieldProblem } from "./proposal-form";
import { useProposalFiles } from "./use-proposal-files";

export type PublicCfp =
  inferRouterOutputs<AppRouter>["cfps"]["publicByEventSlug"];

export type OpenProposal = Pick<
  OpenedDraft,
  "draft" | "submit" | "editedDuringSignIn" | "available" | "hidden"
> & {
  files: Record<string, LocalProposalFile>;
};

export type UpdateDraft = (update: (current: KeptDraft) => KeptDraft) => void;
export type KeptProposal = ReturnType<typeof useKeptProposal>;

export function useKeptProposal(
  open: OpenProposal,
  scope: DraftScope,
  cfp: PublicCfp,
) {
  const stores = browserDraftStores();
  const tieToHistory = useDraftHistory(scope);
  const [draft, setDraft] = useState(open.draft);
  // Two edits can land before a render, and each must build on the version the last one stored.
  const latestDraft = useRef(open.draft);
  const [separated, setSeparated] = useState(false);
  const [problem, setProblem] = useState<FieldProblem>();
  const files = useProposalFiles({
    changeChoice: (fieldKey, change) => {
      setProblem(undefined);
      updateDraft((current) => changeFileChoice(current, fieldKey, change));
    },
    initialFiles: open.files,
    store: {
      save: (fieldKey, file) => currentFileStore().save(fieldKey, file),
      remove: async (fieldKey) => {
        if (!overtaken()) await currentFileStore().remove(fieldKey);
      },
    },
  });

  // Changing a choice can make this a separate draft, so the store is looked up afterwards.
  const currentFileStore = () =>
    proposalFileStore(latestDraft.current.clientDraftId);
  // Another tab's newer version of the draft also owns the file kept for it.
  const overtaken = () => isOvertaken(stores, scope, latestDraft.current);

  function show(next: KeptDraft) {
    latestDraft.current = next;
    setDraft(next);
  }

  /** A file this page does not hold cannot follow, so it is named as missing. */
  async function showSeparate({ copies, draft: next }: SavedDraft) {
    const held = renameCopied(copies, files.currentFiles());
    const copied = restoreProposalFiles(next, held);
    show(copied.draft);
    files.replaceAll(copied.files);
    tieToHistory(next.clientDraftId);
    await keepAll(currentFileStore(), copied.files, files.flagUnsaved);
  }

  function updateDraft(update: (current: KeptDraft) => KeptDraft) {
    const current = latestDraft.current;
    const saved = saveDraft(stores, scope, current, update(current));
    if (saved.draft.clientDraftId === current.clientDraftId) {
      show(saved.draft);
      tieToHistory(current.clientDraftId);
    } else {
      setSeparated(true);
      void showSeparate(saved);
    }
    return saved;
  }

  const separateCopy = () =>
    keepSeparateDraft(stores, scope, latestDraft.current);

  async function retrySave(fieldKey: string) {
    setProblem(undefined);
    if (overtaken()) {
      setSeparated(true);
      await showSeparate(separateCopy());
    }
    await files.retrySave(fieldKey);
  }

  async function separate() {
    const recorded = latestDraft.current;
    const saved = separateCopy();
    await showSeparate(saved);
    if (saved.persisted) await forgetDraft(scope, recorded);
  }

  const fitted = (kept: KeptDraft) =>
    refuseMismatchedFiles(cfp.customFields, kept, files.currentFiles());

  return {
    currentDraft: () => fitted(latestDraft.current),
    draft: fitted(draft),
    files: { ...files, retrySave },
    problem,
    separate,
    separated,
    setProblem,
    updateDraft,
  };
}

async function keepAll(
  store: ProposalFileStore,
  files: OpenProposal["files"],
  onFailure: (fieldKey: string) => void,
) {
  await Promise.all(
    Object.entries(files).map(([fieldKey, file]) =>
      store.save(fieldKey, file).catch(() => onFailure(fieldKey)),
    ),
  );
}

// A draft another tab has changed since stays, with its files.
export async function forgetDraft(scope: DraftScope, draft: KeptDraft) {
  if (!removeDraftVersion(browserDraftStores(), scope, draft)) return;
  await deleteProposalFiles(draft.clientDraftId).catch(() => undefined);
}

// Ties a signed-out draft to this history entry: Back and reload continue it, a fresh visit does not.
function useDraftHistory({ viewer }: DraftScope) {
  const navigate = useIdentityNavigate();
  const location = useLocation();
  return (draftId: string) => {
    const tied = proposalArrivalSchema.parse(location.state ?? {}).draftId;
    if (viewer || tied === draftId) return;
    navigate(
      { pathname: location.pathname, search: location.search },
      { replace: true, state: { draftId } satisfies ProposalArrival },
    );
  };
}
