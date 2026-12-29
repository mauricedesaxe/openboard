import { z } from "zod";

import {
  proposalDraftSchema,
  type FileChoice,
  type ProposalDraft,
} from "../shared/submissions";

import { confirmedFile } from "./file-choices";

export type DraftStores = { tab: Storage; browser: Storage };
export type ProposalViewer = { id: string; email: string } | null;
export type DraftScope = {
  cfpId: string;
  slug: string;
  viewer: ProposalViewer;
};

const keptDraftSchema = proposalDraftSchema
  .omit({ submitAfterSignIn: true })
  .extend({
    // Changes with every content edit. A tab whose version is not the stored one has been
    // overtaken by another tab and must not write over it.
    version: z.uuid().optional(),
    updatedAt: z.number(),
    submitter: z.object({
      role: z.enum(["speaker", "someone-else"]).nullable(),
      email: z.string(),
    }),
  });

export type KeptDraft = z.infer<typeof keptDraftSchema>;
const DRAFT_PREFIX = "openboard:proposal-draft:v2";
// Marks a signed-out draft this tab wrote. Only this tab continues it without signing in, and
// only until someone is seen signed in here.
const TAB_MARK_PREFIX = "openboard:proposal-started:";

export function emptyKeptDraft(): KeptDraft {
  return {
    clientDraftId: crypto.randomUUID(),
    updatedAt: 0,
    step: 0,
    coreAnswers: {
      abstract: "",
      format: "",
      speakerEmail: "",
      speakerName: "",
      title: "",
      track: "",
    },
    customAnswers: {},
    fileAnswers: {},
    fileChoices: {},
    submitter: { role: null, email: "" },
  };
}

export function submitterEmail(draft: KeptDraft): string {
  return normalizeEmail(
    draft.submitter.role === "someone-else"
      ? draft.submitter.email
      : draft.coreAnswers.speakerEmail,
  );
}

// Without a whole address nobody can sign in to claim the draft.
export function namesSubmitter(draft: KeptDraft): boolean {
  return z.email().safeParse(submitterEmail(draft)).success;
}

// Everything a person would call their proposal, so a later comparison notices any edit.
export function draftContent(draft: KeptDraft): string {
  const { coreAnswers, customAnswers, fileAnswers, fileChoices } = draft;
  return JSON.stringify([
    coreAnswers.title,
    coreAnswers.abstract,
    coreAnswers.format,
    coreAnswers.track,
    coreAnswers.speakerName,
    coreAnswers.speakerEmail,
    sortedEntries(customAnswers),
    sortedEntries({
      ...fileAnswers,
      ...Object.fromEntries(
        Object.entries(fileChoices ?? {}).map(([fieldKey, choice]) => [
          fieldKey,
          fileContent(choice),
        ]),
      ),
    }),
    submitterEmail(draft),
  ]);
}

// A confirmed file reads the same before and after its upload, which reuses the upload id.
function fileContent(choice: FileChoice): string {
  return choice.status === "confirmed"
    ? choice.uploadId
    : JSON.stringify([
        choice.reason,
        choice.fileName,
        confirmedFile(choice)?.uploadId,
      ]);
}

function sortedEntries(record: Record<string, string>) {
  return Object.entries(record).sort(([left], [right]) =>
    left < right ? -1 : 1,
  );
}

function hasAnswers(
  draft: Pick<ProposalDraft, "coreAnswers" | "customAnswers">,
) {
  return [
    ...Object.values(draft.coreAnswers),
    ...Object.values(draft.customAnswers),
  ].some((answer) => answer.trim() !== "");
}

export function anonymous(scope: DraftScope): DraftScope {
  return { ...scope, viewer: null };
}

// A signed-out draft outlives its tab only once it names the person who can sign in to open it.
// The browser comes first, because a tab's copy is left over from before the address was typed.
function storesFor(stores: DraftStores, scope: DraftScope): Storage[] {
  return scope.viewer ? [stores.browser] : [stores.browser, stores.tab];
}

function draftKey(scope: DraftScope, draftId: string): string {
  return `${draftKeyPrefix(scope)}${draftId}`;
}

function draftKeyPrefix({ cfpId, viewer }: DraftScope): string {
  return `${DRAFT_PREFIX}:${cfpId}:${viewer ? `user:${viewer.id}` : "anonymous"}:`;
}

export function earlierDraftKey(slug: string): string {
  return `openboard:proposal-draft:${slug}`;
}

function keysOf(store: Storage): string[] {
  return Array.from({ length: store.length }, (_, index) =>
    store.key(index),
  ).filter((key) => key !== null);
}

export function listDrafts(
  stores: DraftStores,
  scope: DraftScope,
): KeptDraft[] {
  const prefix = draftKeyPrefix(scope);
  const draftIds = storesFor(stores, scope)
    .flatMap(keysOf)
    .filter((key) => key.startsWith(prefix))
    .map((key) => key.slice(prefix.length));
  return [...new Set(draftIds)]
    .flatMap((draftId) => readDraft(stores, scope, draftId) ?? [])
    .sort((left, right) => right.updatedAt - left.updatedAt);
}

export function readDraft(
  stores: DraftStores,
  scope: DraftScope,
  draftId: string,
): KeptDraft | undefined {
  const key = draftKey(scope, draftId);
  return storesFor(stores, scope)
    .map((store) => parseDraft(store.getItem(key)))
    .find((draft) => draft !== undefined);
}

export function writeDraft(
  stores: DraftStores,
  scope: DraftScope,
  draft: KeptDraft,
): boolean {
  const key = draftKey(scope, draft.clientDraftId);
  const inBrowser = scope.viewer !== null || namesSubmitter(draft);
  const [store, other] = inBrowser
    ? [stores.browser, stores.tab]
    : [stores.tab, stores.browser];
  try {
    store.setItem(key, JSON.stringify(draft));
    if (!scope.viewer) {
      stores.tab.setItem(`${TAB_MARK_PREFIX}${draft.clientDraftId}`, "open");
    }
  } catch {
    return false;
  }
  other.removeItem(key);
  return true;
}

export function removeDraft(
  stores: DraftStores,
  scope: DraftScope,
  draftId: string,
): void {
  for (const store of storesFor(stores, scope)) {
    store.removeItem(draftKey(scope, draftId));
  }
  if (!scope.viewer) stores.tab.removeItem(`${TAB_MARK_PREFIX}${draftId}`);
}

export function mayContinueSignedOut(
  stores: DraftStores,
  draft: KeptDraft,
): boolean {
  return (
    stores.tab.getItem(`${TAB_MARK_PREFIX}${draft.clientDraftId}`) === "open"
  );
}

export function closeSignedOutDrafts(stores: DraftStores): void {
  for (const key of keysOf(stores.tab)) {
    if (key.startsWith(TAB_MARK_PREFIX)) stores.tab.setItem(key, "closed");
  }
}

function parseDraft(value: string | null): KeptDraft | undefined {
  return keptDraftSchema.safeParse(parseJson(value)).data;
}

// Versions before owner-bound drafts kept one draft for each event, readable by whoever came next.
export function readEarlierDraft(
  stores: DraftStores,
  scope: DraftScope,
): KeptDraft | undefined {
  const earlier = proposalDraftSchema
    .omit({ submitAfterSignIn: true })
    .safeParse(
      parseJson(stores.browser.getItem(earlierDraftKey(scope.slug))),
    ).data;
  if (!earlier || !hasAnswers(earlier)) return undefined;
  // Without recorded choices, the files kept for the draft are only known once it opens.
  return { ...emptyKeptDraft(), fileChoices: undefined, ...earlier };
}

export function parseJson(value: string | null): unknown {
  if (value === null) return undefined;
  try {
    const parsed: unknown = JSON.parse(value);
    return parsed;
  } catch {
    return undefined;
  }
}

export function normalizeEmail(email: string): string {
  return email.trim().toLowerCase();
}
