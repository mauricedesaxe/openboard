import { expect, test } from "vitest";

import {
  changeFileChoice,
  confirmFile,
  fileToSend,
  restoreProposalFiles,
} from "../src/client/file-choices";
import {
  emptyKeptDraft,
  listDrafts,
  type DraftStores,
  type KeptDraft,
} from "../src/client/proposal-draft-store";
import {
  keepSeparateDraft,
  openDraft,
  renameCopied,
  saveDraft,
} from "../src/client/proposal-drafts";
import type { LocalProposalFile } from "../src/client/proposal-file-store";
import { storedFileIdSchema } from "../src/shared/files";

import {
  ada,
  MemoryStorage,
  outlineFile,
  scopeFor,
  withTitle,
} from "./proposal-drafts-support";

// Intent: approved QA problem H04. Neither of two tabs on one draft erases the other's edit or
// leaves a kept draft without the file it names.
test("keeps every edit and file from two tabs on one draft in every order of six steps", () => {
  const scope = scopeFor(ada);
  type Files = Record<string, LocalProposalFile>;
  type Tab = { tab: MemoryStorage; draft: KeptDraft; files: Files };

  // Stands for the browser's file database, which keeps one file for each question of a draft.
  function keep(kept: Record<string, Files>, { draft, files }: Tab) {
    return { ...kept, [draft.clientDraftId]: files };
  }

  function explore(
    browser: MemoryStorage,
    kept: Record<string, Files>,
    tabs: Tab[],
    edits: string[],
    order: string[],
  ): number {
    if (order.length === 6) return 1;
    let orders = 0;
    for (const index of tabs.keys()) {
      for (const event of ["edit", "attach", "reload"]) {
        const nextBrowser = browser.copy();
        const nextTabs = tabs.map((tab) => ({ ...tab, tab: tab.tab.copy() }));
        const current = nextTabs[index];
        if (!current) throw new Error("Expected both tabs.");
        const stores: DraftStores = {
          tab: current.tab,
          browser: nextBrowser,
        };
        let nextKept = kept;
        const nextEdits = [...edits];
        if (event === "reload") {
          const { draft } = openDraft(stores, scope, {});
          const restored = restoreProposalFiles(
            draft,
            kept[draft.clientDraftId] ?? {},
          );
          current.draft = restored.draft;
          current.files = restored.files;
        } else {
          const step = `[tab ${index} ${event} ${order.length}]`;
          let next = current.draft;
          if (event === "edit") {
            nextEdits.push(step);
            next = withTitle(
              next,
              `${next.coreAnswers.title}${step}`,
              ada.email,
            );
          } else {
            const outline = outlineFile(step);
            next = changeFileChoice(next, "outline", () =>
              confirmFile(outline),
            );
            current.files = { outline };
          }
          const saved = saveDraft(stores, scope, current.draft, next);
          if (saved.copies.length > 0) {
            current.files = renameCopied(saved.copies, current.files);
          }
          current.draft = saved.draft;
          nextKept = keep(kept, current);
        }
        const nextOrder = [...order, `${event} ${index}`];
        for (const edit of nextEdits) {
          if (!nextBrowser.contents().includes(edit)) {
            throw new Error(`${nextOrder.join(" > ")} lost ${edit}`);
          }
        }
        for (const draft of listDrafts(stores, scope)) {
          const held = nextKept[draft.clientDraftId] ?? {};
          if (draft.fileChoices?.["outline"] !== undefined) {
            const sent = fileToSend(draft, held, "outline");
            if (sent?.from !== "browser") {
              throw new Error(`${nextOrder.join(" > ")} lost a file`);
            }
          }
        }
        orders += explore(
          nextBrowser,
          nextKept,
          nextTabs,
          nextEdits,
          nextOrder,
        );
      }
    }
    return orders;
  }

  const browser = new MemoryStorage();
  const firstTab = new MemoryStorage();
  const written = saveDraft(
    { tab: firstTab, browser },
    scope,
    emptyKeptDraft(),
    withTitle(emptyKeptDraft(), "Shared draft", ada.email),
  ).draft;
  const secondTab = new MemoryStorage();
  const opened = openDraft({ tab: secondTab, browser }, scope, {}).draft;
  expect(opened).toEqual(written);

  expect(
    explore(
      browser,
      {},
      [
        { tab: firstTab, draft: written, files: {} },
        { tab: secondTab, draft: opened, files: {} },
      ],
      [],
      [],
    ),
  ).toBe(6 ** 6);
}, 20_000);

// Intent: approved QA problem H04. A file uploaded for one draft cannot follow a separate one
// without this browser's copy, and the applicant has to hear that before anything is sent.
test("names a file that a separate draft cannot carry over", () => {
  const stores = { tab: new MemoryStorage(), browser: new MemoryStorage() };
  const scope = scopeFor(ada);
  const outline = outlineFile("Tide tables");
  const chosen = changeFileChoice(
    withTitle(emptyKeptDraft(), "Tide tables", ada.email),
    "outline",
    () => confirmFile(outline),
  );
  const { draft: written } = saveDraft(
    stores,
    scope,
    openDraft(stores, scope, {}).draft,
    {
      ...chosen,
      fileAnswers: { outline: storedFileIdSchema.parse(outline.uploadId) },
    },
  );
  const separate = keepSeparateDraft(stores, scope, written);
  const carried = restoreProposalFiles(
    separate.draft,
    renameCopied(separate.copies, { outline }),
  );
  const sent = fileToSend(carried.draft, carried.files, "outline");
  if (sent?.from !== "browser") throw new Error("The file stayed behind.");
  expect(sent.file.uploadId).not.toBe(outline.uploadId);
  expect(sent.file.bytes).toBe(outline.bytes);

  saveDraft(
    stores,
    scope,
    written,
    withTitle(written, "Tide tables, other tab", ada.email),
  );
  const overtaken = saveDraft(
    stores,
    scope,
    written,
    withTitle(written, "Tide tables, this tab", ada.email),
  );
  expect(
    restoreProposalFiles(overtaken.draft, renameCopied(overtaken.copies, {}))
      .draft.fileChoices,
  ).toEqual({
    outline: {
      status: "unresolved",
      reason: "missing",
      fileName: "outline.pdf",
    },
  });
});
