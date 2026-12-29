import {
  isImpossibleFileField,
  type CustomField,
  type FileField,
} from "../shared/cfps";
import {
  fileProblem,
  fileTypeLabels,
  usableFileTypes,
  type FileRule,
  type StoredFileId,
} from "../shared/files";
import type { FileChoice, ProposalDraft } from "../shared/submissions";

import type { LocalProposalFile } from "./proposal-file-store";
import { withoutKey } from "./without-key";

type AnyDraft = Omit<ProposalDraft, "submitAfterSignIn">;

export type ConfirmedFile = { uploadId: string; fileName: string };
export type RejectedReason = Exclude<
  Extract<FileChoice, { status: "unresolved" }>["reason"],
  "missing"
>;

export function confirmedFile(
  choice: FileChoice | undefined,
): ConfirmedFile | undefined {
  if (!choice) return undefined;
  if (choice.status === "unresolved") return choice.previous;
  return { uploadId: choice.uploadId, fileName: choice.fileName };
}

export function confirmFile(file: ConfirmedFile): FileChoice {
  return {
    status: "confirmed",
    uploadId: file.uploadId,
    fileName: file.fileName,
  };
}

export function rejectFile(
  choice: FileChoice | undefined,
  rejected: { fileName: string; reason: RejectedReason },
): FileChoice {
  return {
    status: "unresolved",
    fileName: rejected.fileName,
    reason: rejected.reason,
    previous: confirmedFile(choice),
  };
}

export function keepPreviousFile(
  choice: FileChoice | undefined,
): FileChoice | undefined {
  const previous = confirmedFile(choice);
  return previous && confirmFile(previous);
}

/**
 * Compares what the applicant last confirmed with what the browser still holds.
 * A stored file with a different upload ID is an older pick, so it is offered
 * back rather than attached.
 */
function restoreChoice(
  choice: FileChoice,
  held: { stored: ConfirmedFile | undefined; uploaded: boolean },
): FileChoice {
  const confirmed = confirmedFile(choice);
  const available =
    held.uploaded || held.stored?.uploadId === confirmed?.uploadId;
  if (choice.status === "unresolved")
    return available ? choice : { ...choice, previous: undefined };
  if (available) return choice;
  return {
    status: "unresolved",
    fileName: choice.fileName,
    reason: "missing",
    previous: held.stored && {
      uploadId: held.stored.uploadId,
      fileName: held.stored.fileName,
    },
  };
}

export function changeFileChoice<Draft extends AnyDraft>(
  draft: Draft,
  fieldKey: string,
  change: (current: FileChoice | undefined) => FileChoice | undefined,
): Draft {
  const fileChoices = draft.fileChoices ?? {};
  const before = fileChoices[fieldKey];
  const after = change(before);
  // An upload belongs to one confirmed file and must not outlive it.
  const keepsUpload =
    confirmedFile(after)?.uploadId === confirmedFile(before)?.uploadId;
  return {
    ...draft,
    fileChoices: after
      ? { ...fileChoices, [fieldKey]: after }
      : withoutKey(fileChoices, fieldKey),
    fileAnswers: keepsUpload
      ? draft.fileAnswers
      : withoutKey(draft.fileAnswers, fieldKey),
  };
}

/** `stray` names stored files that no choice refers to any more. */
export function restoreProposalFiles<Draft extends AnyDraft>(
  draft: Draft,
  stored: Record<string, LocalProposalFile>,
): {
  draft: Draft;
  files: Record<string, LocalProposalFile>;
  stray: string[];
} {
  const restored = draft.fileChoices
    ? {
        ...draft,
        fileChoices: Object.fromEntries(
          Object.entries(draft.fileChoices).map(([key, choice]) => [
            key,
            restoreChoice(choice, {
              stored: stored[key],
              uploaded: Boolean(draft.fileAnswers[key]),
            }),
          ]),
        ),
      }
    : adoptStoredFiles(draft, stored);
  return {
    draft: restored,
    files: Object.fromEntries(
      Object.entries(stored).filter(
        ([key, file]) =>
          confirmedFile(restored.fileChoices[key])?.uploadId === file.uploadId,
      ),
    ),
    stray: Object.keys(stored).filter((key) => !restored.fileChoices[key]),
  };
}

/**
 * Drafts saved before choices were recorded left no trace of a rejected or lost
 * file, so what is held is attached. They open only by the applicant's own
 * press, which is what keeps such a file from being sent unseen.
 */
function adoptStoredFiles<Draft extends AnyDraft>(
  draft: Draft,
  stored: Record<string, LocalProposalFile>,
) {
  const fileChoices: Record<string, FileChoice> = {};
  for (const [key, uploadId] of Object.entries(draft.fileAnswers))
    fileChoices[key] = confirmFile({ uploadId, fileName: "Uploaded file" });
  for (const [key, file] of Object.entries(stored))
    fileChoices[key] = confirmFile(file);
  return { ...draft, submitAfterSignIn: false, fileChoices };
}

/**
 * Holds each file in the browser to the question it answers now. A draft can
 * hold a file the question never took, or no longer takes.
 */
export function refuseMismatchedFiles<Draft extends AnyDraft>(
  fields: CustomField[],
  draft: Draft,
  files: Record<string, LocalProposalFile>,
): Draft {
  const fileChoices = { ...draft.fileChoices };
  for (const field of fields) {
    const choice = fileChoices[field.key];
    const file = files[field.key];
    if (field.type !== "file" || !choice || !file) continue;
    if (confirmedFile(choice)?.uploadId !== file.uploadId) continue;
    const reason = fileProblem(field, {
      bytes: new Uint8Array(file.bytes),
      contentType: file.contentType,
    });
    if (!reason) continue;
    fileChoices[field.key] =
      choice.status === "confirmed"
        ? rejectFile(undefined, { fileName: file.fileName, reason })
        : { ...choice, previous: undefined };
  }
  return { ...draft, submitAfterSignIn: false, fileChoices };
}

export function fileToSend(
  draft: AnyDraft,
  files: Record<string, LocalProposalFile>,
  fieldKey: string,
):
  | { from: "browser"; file: LocalProposalFile }
  | { from: "server"; fileId: StoredFileId }
  | undefined {
  const choice = draft.fileChoices?.[fieldKey];
  if (choice?.status !== "confirmed") return undefined;
  const file = files[fieldKey];
  if (file?.uploadId === choice.uploadId) return { from: "browser", file };
  const fileId = draft.fileAnswers[fieldKey];
  return fileId && { from: "server", fileId };
}

export function fileRuleLabel(rule: FileRule): string {
  return `${fileTypeLabels(usableFileTypes(rule.acceptedTypes))} up to ${rule.maxSizeMb} MB`;
}

export function unresolvedFileMessage(
  field: FileField,
  choice: Extract<FileChoice, { status: "unresolved" }>,
): string {
  const name = `“${choice.fileName}”`;
  if (isImpossibleFileField(field)) return `${name} was not attached.`;
  const rule = fileRuleLabel(field);
  switch (choice.reason) {
    case "type":
      return `${name} was not attached. This question takes a ${rule}.`;
    case "size":
      return `${name} was not attached. It is larger than ${field.maxSizeMb} MB.`;
    case "content":
      return `${name} was not attached. Its contents do not match its file type. Export it again as a ${rule}.`;
    case "unreadable":
      return `${name} was not attached. This browser could not read it.`;
    case "missing":
      return `${name} is no longer saved in this browser, so it is not attached.`;
  }
}
