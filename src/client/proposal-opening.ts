import { restoreProposalFiles } from "./file-choices";
import { browserDraftStores, type ProposalArrival } from "./proposal-arrival";
import type { DraftScope } from "./proposal-draft-store";
import {
  chooseDraft,
  isOvertaken,
  openDraft,
  renameCopied,
  type FileCopy,
  type OpenedDraft,
} from "./proposal-drafts";
import {
  loadProposalFiles,
  proposalFileStore,
  type LocalProposalFile,
} from "./proposal-file-store";
import { draftForForm } from "./proposal-form-changes";
import type { OpenProposal, PublicCfp } from "./proposal-form-state";

export async function openProposal(
  scope: DraftScope,
  cfp: PublicCfp,
  arrival: ProposalArrival,
): Promise<OpenProposal> {
  const stores = browserDraftStores();
  const { copies, ...opened } = openDraft(stores, scope, {
    draftId: arrival.draftId,
    returnId: arrival.returnId ?? undefined,
  });
  await copyKeptFiles(copies, opened.draft.clientDraftId);
  const stored = await loadProposalFiles(opened.draft.clientDraftId).catch(
    (): Record<string, LocalProposalFile> => ({}),
  );
  const restored = restoreProposalFiles(opened.draft, stored);
  // Another tab may have attached the file since this draft was read.
  if (!isOvertaken(stores, scope, opened.draft)) {
    const store = proposalFileStore(opened.draft.clientDraftId);
    for (const fieldKey of restored.stray) {
      void store.remove(fieldKey).catch(() => undefined);
    }
  }
  // Saved only with the applicant's next edit, so a visit alone changes nothing they kept.
  const draft = draftForForm(restored.draft, cfp);
  return {
    ...opened,
    draft,
    files: restored.files,
    submit: opened.submit && !draft.formReview,
  };
}

export async function openAvailable(
  scope: DraftScope,
  cfp: PublicCfp,
  choice: OpenedDraft["available"][number],
): Promise<OpenProposal | undefined> {
  const earlierFiles =
    choice.source === "earlier"
      ? await loadProposalFiles(choice.draftId).catch(() => undefined)
      : undefined;
  const chosen = chooseDraft(browserDraftStores(), scope, choice, earlierFiles);
  if (!chosen) return undefined;
  await copyKeptFiles(chosen.copies, chosen.draftId);
  return openProposal(scope, cfp, { draftId: chosen.draftId });
}

// A file that cannot be copied is named as missing once the draft opens.
async function copyKeptFiles(copies: FileCopy[], draftId: string) {
  const [first] = copies;
  if (!first) return;
  const store = proposalFileStore(draftId);
  try {
    const kept = await loadProposalFiles(first.draftId);
    for (const [fieldKey, file] of Object.entries(renameCopied(copies, kept))) {
      await store.save(fieldKey, file);
    }
  } catch {
    return;
  }
}
