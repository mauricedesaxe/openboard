import { z } from "zod";

import type { FileChoice } from "../shared/submissions";

import { confirmedFile, restoreProposalFiles } from "./file-choices";
import {
  anonymous,
  closeSignedOutDrafts,
  draftContent,
  earlierDraftKey,
  emptyKeptDraft,
  listDrafts,
  mayContinueSignedOut,
  namesSubmitter,
  normalizeEmail,
  parseJson,
  readDraft,
  readEarlierDraft,
  removeDraft,
  submitterEmail,
  writeDraft,
  type DraftScope,
  type DraftStores,
  type KeptDraft,
  type ProposalViewer,
} from "./proposal-draft-store";
import type { LocalProposalFile } from "./proposal-file-store";

// Upload ids, and the draft whose kept file the copy is made from.
export type FileCopy = {
  draftId: string;
  fieldKey: string;
  from: string;
  to: string;
};
export type SavedDraft = {
  draft: KeptDraft;
  copies: FileCopy[];
  persisted: boolean;
};

const proposalReturnSchema = z.object({
  id: z.uuid(),
  cfpId: z.string(),
  draftId: z.uuid(),
  content: z.string(),
  email: z.string(),
  verifiedUserId: z.string().nullable(),
});

const RETURN_KEY = "openboard:proposal-return";

export type OpenedDraft = {
  draft: KeptDraft;
  copies: FileCopy[];
  submit: boolean;
  editedDuringSignIn: boolean;
  // Drafts the viewer may open on purpose. Titles are present only for the viewer's own drafts.
  available: Array<{
    draftId: string;
    source: "own" | "signed-out" | "unaddressed" | "earlier";
    title?: string;
  }>;
  hidden: HiddenDraft[];
};

// Why a draft in this browser stays closed: it names someone else, it waits in this tab for any
// signed-in person, or an earlier version saved it without an address to match.
type HiddenDraft = "addressed" | "unaddressed" | "unmatchable";

export function openDraft(
  stores: DraftStores,
  scope: DraftScope,
  arrival: { draftId?: string | undefined; returnId?: string | undefined },
): OpenedDraft {
  return scope.viewer
    ? openPersonalDraft(stores, scope, scope.viewer, arrival.returnId)
    : openAnonymousDraft(stores, scope, arrival.draftId);
}

function openAnonymousDraft(
  stores: DraftStores,
  scope: DraftScope,
  continuedDraftId: string | undefined,
): OpenedDraft {
  const kept = listDrafts(stores, scope);
  const continuable = kept.filter((draft) =>
    mayContinueSignedOut(stores, draft),
  );
  const continued = continuable.find(
    (draft) => draft.clientDraftId === continuedDraftId,
  );
  return {
    draft: continued ?? emptyKeptDraft(),
    copies: [],
    submit: false,
    editedDuringSignIn: false,
    available: continuable
      .filter((draft) => draft !== continued)
      .map((draft) => ({ draftId: draft.clientDraftId, source: "signed-out" })),
    hidden: listHidden(
      kept.filter((draft) => !continuable.includes(draft)),
      readEarlierDraft(stores, scope),
    ),
  };
}

function openPersonalDraft(
  stores: DraftStores,
  scope: DraftScope,
  viewer: NonNullable<ProposalViewer>,
  returnId: string | undefined,
): OpenedDraft {
  const verified = takeVerifiedReturn(stores, scope, viewer);
  const returned =
    verified && readDraft(stores, anonymous(scope), verified.draftId);
  const unchanged = returned && draftContent(returned) === verified?.content;
  const adopted = returned && adoptDraft(stores, scope, returned);
  if (returned && adopted?.persisted) {
    removeDraft(stores, anonymous(scope), returned.clientDraftId);
  }
  closeSignedOutDrafts(stores);

  const own = listDrafts(stores, scope);
  const tabDraftId = stores.tab.getItem(tabDraftKey(scope));
  const draft =
    adopted?.draft ??
    own.find(({ clientDraftId }) => clientDraftId === tabDraftId) ??
    own[0] ??
    emptyKeptDraft();
  stores.tab.setItem(tabDraftKey(scope), draft.clientDraftId);

  return {
    draft,
    copies: adopted?.copies ?? [],
    submit: Boolean(unchanged) && verified?.id === returnId,
    editedDuringSignIn: Boolean(returned) && !unchanged,
    ...listOtherDrafts(stores, scope, viewer, own, draft),
  };
}

// Any signed-in visit to any call uses the return up. A signed-out visit leaves it in place.
function takeVerifiedReturn(
  stores: DraftStores,
  scope: DraftScope,
  viewer: NonNullable<ProposalViewer>,
) {
  const proposalReturn = readReturn(stores);
  stores.tab.removeItem(RETURN_KEY);
  return proposalReturn?.cfpId === scope.cfpId &&
    proposalReturn.verifiedUserId === viewer.id
    ? proposalReturn
    : undefined;
}

function listOtherDrafts(
  stores: DraftStores,
  scope: DraftScope,
  viewer: NonNullable<ProposalViewer>,
  own: KeptDraft[],
  draft: KeptDraft,
): Pick<OpenedDraft, "available" | "hidden"> {
  const unclaimed = listDrafts(stores, anonymous(scope));
  const openable = unclaimed.filter((candidate) => mayOpen(candidate, viewer));
  const earlier = readEarlierDraft(stores, scope);
  const mayOpenEarlier = earlier !== undefined && belongsTo(earlier, viewer);
  return {
    available: [
      ...own
        .filter(({ clientDraftId }) => clientDraftId !== draft.clientDraftId)
        .map(({ clientDraftId, coreAnswers }) => ({
          draftId: clientDraftId,
          source: "own" as const,
          title: coreAnswers.title,
        })),
      ...openable.map((candidate) => ({
        draftId: candidate.clientDraftId,
        source: namesSubmitter(candidate)
          ? ("signed-out" as const)
          : ("unaddressed" as const),
      })),
      ...(mayOpenEarlier
        ? [{ draftId: earlier.clientDraftId, source: "earlier" as const }]
        : []),
    ],
    hidden: listHidden(
      unclaimed.filter((candidate) => !openable.includes(candidate)),
      mayOpenEarlier ? undefined : earlier,
    ),
  };
}

function listHidden(
  drafts: KeptDraft[],
  earlier: KeptDraft | undefined,
): HiddenDraft[] {
  const reasons = drafts.map((draft) =>
    namesSubmitter(draft) ? "addressed" : "unaddressed",
  );
  if (!earlier) return [...new Set(reasons)];
  return [
    ...new Set<HiddenDraft>([
      ...reasons,
      namesSubmitter(earlier) ? "addressed" : "unmatchable",
    ]),
  ];
}

// Opening a listed draft is always the viewer's own click, never part of a visit.
export function chooseDraft(
  stores: DraftStores,
  scope: DraftScope,
  choice: OpenedDraft["available"][number],
  earlierFiles?: Record<string, LocalProposalFile>,
): { copies: FileCopy[]; draftId: string } | undefined {
  if (choice.source === "own" || !scope.viewer) {
    if (scope.viewer) stores.tab.setItem(tabDraftKey(scope), choice.draftId);
    return { copies: [], draftId: choice.draftId };
  }
  const source =
    choice.source === "earlier"
      ? readEarlierDraft(stores, scope)
      : readDraft(stores, anonymous(scope), choice.draftId);
  const allowed = choice.source === "earlier" ? belongsTo : mayOpen;
  if (!source || !allowed(source, scope.viewer)) return undefined;
  // An older draft's files are recorded first, so one that cannot come along is named as missing.
  const recorded =
    earlierFiles && !source.fileChoices
      ? restoreProposalFiles(source, earlierFiles).draft
      : source;
  const adopted = adoptDraft(stores, scope, recorded);
  if (!adopted.persisted) return undefined;
  stores.tab.setItem(tabDraftKey(scope), adopted.draft.clientDraftId);
  if (choice.source === "earlier") {
    stores.browser.removeItem(earlierDraftKey(scope.slug));
  } else {
    removeDraft(stores, anonymous(scope), source.clientDraftId);
  }
  return {
    copies: adopted.copies,
    draftId: adopted.draft.clientDraftId,
  };
}

export function saveDraft(
  stores: DraftStores,
  scope: DraftScope,
  current: KeptDraft,
  next: KeptDraft,
): SavedDraft {
  const overtaken = isOvertaken(stores, scope, current);
  if (draftContent(next) === draftContent(current)) {
    return {
      draft: next,
      copies: [],
      persisted: overtaken || writeDraft(stores, scope, next),
    };
  }
  return overtaken
    ? keepSeparateDraft(stores, scope, next)
    : keepNewVersion(stores, scope, next);
}

// An upload id names one draft's file on the server, so a separate draft needs its own.
export function keepSeparateDraft(
  stores: DraftStores,
  scope: DraftScope,
  draft: KeptDraft,
): SavedDraft {
  const copies = Object.entries(draft.fileChoices ?? {}).flatMap(
    ([fieldKey, choice]) => {
      const from = confirmedFile(choice)?.uploadId;
      return from
        ? [
            {
              draftId: draft.clientDraftId,
              fieldKey,
              from,
              to: crypto.randomUUID(),
            },
          ]
        : [];
    },
  );
  const separate = {
    ...draft,
    clientDraftId: crypto.randomUUID(),
    fileAnswers: {},
    fileChoices: Object.fromEntries(
      Object.entries(draft.fileChoices ?? {}).map(([fieldKey, choice]) => [
        fieldKey,
        renameFile(
          choice,
          copies.find((copy) => copy.fieldKey === fieldKey),
        ),
      ]),
    ),
  };
  return { ...keepNewVersion(stores, scope, separate), copies };
}

function renameFile(
  choice: FileChoice,
  copy: FileCopy | undefined,
): FileChoice {
  if (!copy) return choice;
  if (choice.status === "confirmed") return { ...choice, uploadId: copy.to };
  return {
    ...choice,
    previous: choice.previous && { ...choice.previous, uploadId: copy.to },
  };
}

export function renameCopied(
  copies: FileCopy[],
  files: Record<string, LocalProposalFile>,
): Record<string, LocalProposalFile> {
  return Object.fromEntries(
    copies.flatMap(({ fieldKey, from, to }) => {
      const file = files[fieldKey];
      return file?.uploadId === from
        ? [[fieldKey, { ...file, uploadId: to }]]
        : [];
    }),
  );
}

export function isOvertaken(
  stores: DraftStores,
  scope: DraftScope,
  draft: KeptDraft,
): boolean {
  return (
    readDraft(stores, scope, draft.clientDraftId)?.version !== draft.version
  );
}

function keepNewVersion(
  stores: DraftStores,
  scope: DraftScope,
  draft: KeptDraft,
): SavedDraft {
  const versioned = {
    ...draft,
    version: crypto.randomUUID(),
    updatedAt: Date.now(),
  };
  if (!writeDraft(stores, scope, versioned)) {
    return { draft, copies: [], persisted: false };
  }
  if (scope.viewer) {
    stores.tab.setItem(tabDraftKey(scope), versioned.clientDraftId);
  }
  return { draft: versioned, copies: [], persisted: true };
}

export function removeDraftVersion(
  stores: DraftStores,
  scope: DraftScope,
  draft: KeptDraft,
): boolean {
  const stored = readDraft(stores, scope, draft.clientDraftId);
  if (!stored || stored.version !== draft.version) return false;
  removeDraft(stores, scope, draft.clientDraftId);
  return true;
}

export function startProposalReturn(
  stores: DraftStores,
  scope: DraftScope,
  draft: KeptDraft,
): string {
  const id = crypto.randomUUID();
  stores.tab.setItem(
    RETURN_KEY,
    JSON.stringify({
      id,
      cfpId: scope.cfpId,
      draftId: draft.clientDraftId,
      content: draftContent(draft),
      email: submitterEmail(draft),
      verifiedUserId: null,
    } satisfies z.infer<typeof proposalReturnSchema>),
  );
  return id;
}

export function findProposalReturn(
  stores: DraftStores,
  id: string | null,
):
  | { draftId: string; email: string; verified: boolean; unchanged: boolean }
  | undefined {
  const proposalReturn = readReturn(stores);
  if (!proposalReturn || proposalReturn.id !== id) return undefined;
  const draft = readDraft(
    stores,
    { cfpId: proposalReturn.cfpId, slug: "", viewer: null },
    proposalReturn.draftId,
  );
  return {
    draftId: proposalReturn.draftId,
    email: proposalReturn.email,
    verified: proposalReturn.verifiedUserId !== null,
    unchanged: draft ? draftContent(draft) === proposalReturn.content : false,
  };
}

export function confirmProposalReturn(
  stores: DraftStores,
  id: string | null,
  user: NonNullable<ProposalViewer>,
): void {
  const proposalReturn = readReturn(stores);
  if (
    proposalReturn?.id !== id ||
    proposalReturn?.email !== normalizeEmail(user.email)
  ) {
    return;
  }
  stores.tab.setItem(
    RETURN_KEY,
    JSON.stringify({ ...proposalReturn, verifiedUserId: user.id }),
  );
}

export function cancelProposalReturn(stores: DraftStores): void {
  stores.tab.removeItem(RETURN_KEY);
}

export function secureTabForUser(stores: DraftStores, userId: string): void {
  if (readReturn(stores)?.verifiedUserId !== userId) {
    stores.tab.removeItem(RETURN_KEY);
  }
  closeSignedOutDrafts(stores);
}

function adoptDraft(
  stores: DraftStores,
  scope: DraftScope,
  source: KeptDraft,
): SavedDraft {
  const stored = readDraft(stores, scope, source.clientDraftId);
  if (stored && draftContent(stored) === draftContent(source)) {
    return { draft: stored, copies: [], persisted: true };
  }
  // A stored file belongs to whoever uploaded it, so the new owner uploads the kept file again.
  const claimed = { ...source, fileAnswers: {} };
  return stored
    ? keepSeparateDraft(stores, scope, claimed)
    : keepNewVersion(stores, scope, claimed);
}

// A draft that names nobody is only ever found in the tab that wrote it.
function mayOpen(
  draft: KeptDraft,
  viewer: NonNullable<ProposalViewer>,
): boolean {
  return belongsTo(draft, viewer) || !namesSubmitter(draft);
}

function belongsTo(
  draft: KeptDraft,
  viewer: NonNullable<ProposalViewer>,
): boolean {
  const owner = submitterEmail(draft);
  return owner !== "" && owner === normalizeEmail(viewer.email);
}

function tabDraftKey({ cfpId, viewer }: DraftScope): string {
  return `openboard:proposal-tab:${cfpId}:${viewer?.id ?? "anonymous"}`;
}

function readReturn(stores: DraftStores) {
  return proposalReturnSchema.safeParse(
    parseJson(stores.tab.getItem(RETURN_KEY)),
  ).data;
}
