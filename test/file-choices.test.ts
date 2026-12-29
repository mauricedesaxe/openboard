import { expect, test } from "vitest";

import {
  changeFileChoice,
  confirmFile,
  fileToSend,
  keepPreviousFile,
  refuseMismatchedFiles,
  rejectFile,
  restoreProposalFiles,
  unresolvedFileMessage,
} from "../src/client/file-choices";
import type { LocalProposalFile } from "../src/client/proposal-file-store";
import { fileChoiceProblem } from "../src/client/proposal-form";
import type { FileField } from "../src/shared/cfps";
import type { StoredFileId } from "../src/shared/files";
import type { ProposalDraft } from "../src/shared/submissions";

const field: FileField = {
  key: "outline",
  label: "Session outline",
  type: "file",
  required: false,
  acceptedTypes: ["application/pdf"],
  maxSizeMb: 1,
};

const events = [
  "pick",
  "pick without saving",
  "refused pick",
  "keep previous",
  "remove",
  "upload",
  "reload",
] as const;
type Event = (typeof events)[number];

/** What the page and browser hold, driven only through the shipped functions. */
type Held = {
  draft: ProposalDraft;
  files: Record<string, LocalProposalFile>;
  stored: Record<string, LocalProposalFile>;
};

/** What the applicant would say: which file they chose, and whether they still have to decide. */
type Intended = {
  chosen: number | undefined;
  undecided: boolean;
  savedInBrowser: number | undefined;
  uploaded: number | undefined;
};

function localFile(pick: number): LocalProposalFile {
  return {
    uploadId: `pick-${pick}`,
    fileName: `outline-v${pick}.pdf`,
    contentType: "application/pdf",
    bytes: new ArrayBuffer(0),
  };
}

function hold(held: Held, event: Event, pick: number): Held {
  const change = (update: Parameters<typeof changeFileChoice>[2]) =>
    changeFileChoice(held.draft, field.key, update);
  switch (event) {
    case "pick":
    case "pick without saving": {
      const files = { [field.key]: localFile(pick) };
      return {
        draft: change(() => confirmFile(localFile(pick))),
        files,
        stored: event === "pick" ? files : held.stored,
      };
    }
    case "refused pick":
      return {
        ...held,
        draft: change((current) =>
          rejectFile(current, { fileName: "too-large.pdf", reason: "size" }),
        ),
      };
    case "keep previous":
      return { ...held, draft: change(keepPreviousFile) };
    case "remove":
      return { draft: change(() => undefined), files: {}, stored: {} };
    case "upload": {
      const send = fileToSend(held.draft, held.files, field.key);
      if (send?.from !== "browser") return held;
      return {
        ...held,
        draft: {
          ...held.draft,
          fileAnswers: {
            // Branded only by type; the prefix tells stored files from picks.
            [field.key]: `stored-${send.file.uploadId}` as StoredFileId,
          },
        },
      };
    }
    case "reload": {
      const { draft, files } = restoreProposalFiles(held.draft, held.stored);
      return { ...held, draft, files };
    }
  }
}

function intend(was: Intended, event: Event, pick: number): Intended {
  switch (event) {
    case "pick":
      return {
        chosen: pick,
        undecided: false,
        savedInBrowser: pick,
        uploaded: undefined,
      };
    case "pick without saving":
      return { ...was, chosen: pick, undecided: false, uploaded: undefined };
    case "refused pick":
      return { ...was, undecided: true };
    case "keep previous":
      return { ...was, undecided: false };
    case "remove":
      return {
        chosen: undefined,
        undecided: false,
        savedInBrowser: undefined,
        uploaded: undefined,
      };
    case "upload":
      return was.undecided ? was : { ...was, uploaded: was.chosen };
    case "reload":
      return intendAfterReload(was);
  }
}

function intendAfterReload(was: Intended): Intended {
  const survives =
    was.chosen === undefined ||
    was.chosen === was.savedInBrowser ||
    was.chosen === was.uploaded;
  if (survives) return was;
  return {
    ...was,
    // Only a file the page names again can be kept.
    chosen: was.undecided ? undefined : was.savedInBrowser,
    undecided: true,
  };
}

// Repair asked for issue reports C04 and H06: "Stop mismatched, invalid or
// undurable choices from submitting an earlier file or no file." Every order of
// up to six events.
test("a proposal carries exactly the file the applicant last confirmed", () => {
  let orders = 0;
  function check(held: Held, intended: Intended, history: Event[]) {
    orders += 1;
    const blocked =
      fileChoiceProblem(field, held.draft.fileChoices?.[field.key]) !==
      undefined;
    const send = fileToSend(held.draft, held.files, field.key);
    const sent =
      send && (send.from === "browser" ? send.file.uploadId : send.fileId);
    const context = history.join(", ");
    expect(blocked, context).toBe(intended.undecided);
    if (intended.undecided || intended.chosen === undefined)
      expect(sent, context).toBeUndefined();
    else
      expect(
        [`pick-${intended.chosen}`, `stored-pick-${intended.chosen}`],
        context,
      ).toContain(sent);
    if (history.length === 6) return;
    for (const event of events) {
      // The page offers "Keep" only beside a refused pick with a file before it.
      if (
        event === "keep previous" &&
        (!intended.undecided || intended.chosen === undefined)
      )
        continue;
      const pick = history.length + 1;
      check(hold(held, event, pick), intend(intended, event, pick), [
        ...history,
        event,
      ]);
    }
  }
  check(
    { draft: emptyDraft(), files: {}, stored: {} },
    {
      chosen: undefined,
      undecided: false,
      savedInBrowser: undefined,
      uploaded: undefined,
    },
    [],
  );
  expect(orders).toBeGreaterThan(50_000);
});

// Drafts written before file choices were recorded are still in browsers.
test("an older draft shows its stored file and waits for the applicant", () => {
  const restored = restoreProposalFiles(
    { ...emptyDraft(), fileChoices: undefined, submitAfterSignIn: true },
    { outline: localFile(1) },
  );
  expect(restored.draft.submitAfterSignIn).toBe(false);
  expect(restored.draft.fileChoices).toEqual({
    outline: {
      status: "confirmed",
      uploadId: "pick-1",
      fileName: "outline-v1.pdf",
    },
  });
});

// Issue report C04: "Block submission until the applicant selects a valid file".
// Issue report H05: the earlier form let a PowerPoint be attached to a
// PowerPoint question.
test("a file held for a question that does not take it is never sent", () => {
  const powerPoint: LocalProposalFile = {
    uploadId: "pick-1",
    fileName: "deck.pptx",
    contentType: POWERPOINT,
    bytes: new Uint8Array([0x50, 0x4b, 0x03, 0x04]).buffer,
  };
  const older = restoreProposalFiles<ProposalDraft>(
    { ...emptyDraft(), fileChoices: undefined },
    { outline: powerPoint },
  );
  const questions = [
    { question: field, says: /takes a PDF up to 1 MB/ },
    {
      question: { ...field, required: true },
      says: /takes a PDF up to 1 MB/,
    },
    {
      question: { ...field, acceptedTypes: [POWERPOINT] },
      says: /was not attached\.$/,
    },
  ];
  for (const { question, says } of questions) {
    const draft = refuseMismatchedFiles([question], older.draft, older.files);
    const choice = draft.fileChoices?.["outline"];
    if (choice?.status !== "unresolved") throw new Error("It stayed attached.");
    expect(unresolvedFileMessage(question, choice)).toMatch(says);
    expect(choice.previous).toBeUndefined();
    expect(fileChoiceProblem(question, choice)).toBe(
      "Decide what to attach for Session outline.",
    );
    expect(fileToSend(draft, older.files, "outline")).toBeUndefined();

    // A refused pick over it must not offer the PowerPoint back.
    const refusedAgain = changeFileChoice(older.draft, "outline", (current) =>
      rejectFile(current, { fileName: "notes.txt", reason: "type" }),
    );
    expect(
      refuseMismatchedFiles([question], refusedAgain, older.files)
        .fileChoices?.["outline"],
    ).toEqual({ status: "unresolved", fileName: "notes.txt", reason: "type" });

    const removed = changeFileChoice(older.draft, "outline", () => undefined);
    expect(fileChoiceProblem(question, removed.fileChoices?.["outline"])).toBe(
      question.required ? "Choose a file for Session outline." : undefined,
    );
  }
});

const POWERPOINT =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation";

function emptyDraft(): ProposalDraft {
  return {
    clientDraftId: "5f6f3c52-6d5e-4f0e-9a49-3d1a3f3f8f10",
    submitAfterSignIn: false,
    step: 2,
    coreAnswers: {
      title: "Moving a busy service between databases",
      abstract: "What we learned moving a busy service between two databases.",
      format: "Talk",
      track: "",
      speakerName: "Ines Okafor",
      speakerEmail: "ines@example.com",
    },
    customAnswers: {},
    fileAnswers: {},
    fileChoices: {},
  };
}
