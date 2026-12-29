import { useRef, useState } from "react";

import type { FileField } from "../shared/cfps";
import { declaredFileProblem, fileProblem } from "../shared/files";
import type { FileChoice } from "../shared/submissions";

import {
  confirmFile,
  keepPreviousFile,
  rejectFile,
  type RejectedReason,
} from "./file-choices";
import type {
  LocalProposalFile,
  ProposalFileStore,
} from "./proposal-file-store";
import { withoutKey } from "./without-key";

type ChangeChoice = (
  fieldKey: string,
  update: (current: FileChoice | undefined) => FileChoice | undefined,
) => void;
type HeldFiles = Record<string, LocalProposalFile>;

export type FileActivity = "checking" | "save-failed" | "remove-failed";

/**
 * Owns the bytes behind each file choice. `choices` stay with the page, which
 * decides how they are kept; `store` is absent where nothing outlives the page.
 */
export function useProposalFiles({
  changeChoice,
  initialFiles = {},
  store,
}: {
  changeChoice: ChangeChoice;
  initialFiles?: HeldFiles;
  store?: ProposalFileStore;
}) {
  const { changeFiles, files, latestFiles } = useHeldFiles(initialFiles);
  const { activity, attempt, begin, clearActivity, mark } = useFileActivity();

  async function saveCopy(
    fieldKey: string,
    file: LocalProposalFile,
    isLatest: () => boolean,
  ) {
    if (!store) {
      mark(fieldKey, undefined);
      return;
    }
    mark(fieldKey, "checking");
    await attempt(fieldKey, isLatest, "save-failed", () =>
      store.save(fieldKey, file),
    );
  }

  async function select(field: FileField, file: File) {
    const isLatest = begin(field.key);
    mark(field.key, "checking");
    const result = await readProposalFile(field, file);
    if (!isLatest()) return;
    if (!result.ok) {
      changeChoice(field.key, (current) =>
        rejectFile(current, { fileName: file.name, reason: result.reason }),
      );
      mark(field.key, undefined);
      return;
    }
    changeFiles((current) => ({ ...current, [field.key]: result.value }));
    changeChoice(field.key, () => confirmFile(result.value));
    const kept = latestFiles.current[field.key] ?? result.value;
    await saveCopy(field.key, kept, isLatest);
  }

  async function retrySave(fieldKey: string) {
    const file = latestFiles.current[fieldKey];
    if (file) await saveCopy(fieldKey, file, begin(fieldKey));
  }

  function keepPrevious(fieldKey: string) {
    begin(fieldKey);
    changeChoice(fieldKey, keepPreviousFile);
    mark(fieldKey, undefined);
  }

  async function remove(fieldKey: string) {
    const isLatest = begin(fieldKey);
    changeChoice(fieldKey, () => undefined);
    changeFiles((current) => withoutKey(current, fieldKey));
    mark(fieldKey, undefined);
    if (!store) return;
    await attempt(fieldKey, isLatest, "remove-failed", () =>
      store.remove(fieldKey),
    );
  }

  function reset() {
    clearActivity();
    changeFiles(() => ({}));
  }

  return {
    files,
    activity,
    checking: Object.values(activity).includes("checking"),
    select,
    retrySave,
    keepPrevious,
    remove,
    flagUnsaved: (fieldKey: string) => mark(fieldKey, "save-failed"),
    currentFiles: () => latestFiles.current,
    replaceAll: (next: HeldFiles) => changeFiles(() => next),
    reset,
  };
}

function useHeldFiles(initialFiles: HeldFiles) {
  const [files, setFiles] = useState(initialFiles);
  // A change of choice can rename every file before the next render.
  const latestFiles = useRef(initialFiles);

  function changeFiles(change: (current: HeldFiles) => HeldFiles) {
    latestFiles.current = change(latestFiles.current);
    setFiles(latestFiles.current);
  }

  return { changeFiles, files, latestFiles };
}

function useFileActivity() {
  const [activity, setActivity] = useState<
    Record<string, FileActivity | undefined>
  >({});
  // Reading and saving are asynchronous, so a slow earlier pick must not land
  // on top of a later pick or a removal.
  const latestAction = useRef(new Map<string, symbol>());

  function begin(fieldKey: string) {
    const action = Symbol(fieldKey);
    latestAction.current.set(fieldKey, action);
    return () => latestAction.current.get(fieldKey) === action;
  }

  function mark(fieldKey: string, next: FileActivity | undefined) {
    setActivity((current) => ({ ...current, [fieldKey]: next }));
  }

  async function attempt(
    fieldKey: string,
    isLatest: () => boolean,
    failure: FileActivity,
    work: () => Promise<void>,
  ) {
    let outcome: FileActivity | undefined;
    try {
      await work();
    } catch {
      outcome = failure;
    }
    if (isLatest()) mark(fieldKey, outcome);
  }

  function clearActivity() {
    latestAction.current.clear();
    setActivity({});
  }

  return { activity, attempt, begin, clearActivity, mark };
}

async function readProposalFile(
  field: FileField,
  file: File,
): Promise<
  { ok: true; value: LocalProposalFile } | { ok: false; reason: RejectedReason }
> {
  // Checked before reading, so an enormous pick is never loaded into memory.
  const declared = declaredFileProblem(field, {
    contentType: file.type,
    sizeBytes: file.size,
  });
  if (declared) return { ok: false, reason: declared };
  let bytes: ArrayBuffer;
  try {
    bytes = await file.arrayBuffer();
  } catch {
    return { ok: false, reason: "unreadable" };
  }
  const problem = fileProblem(field, {
    bytes: new Uint8Array(bytes),
    contentType: file.type,
  });
  if (problem) return { ok: false, reason: problem };
  return {
    ok: true,
    value: {
      uploadId: crypto.randomUUID(),
      fileName: file.name,
      contentType: file.type,
      bytes,
    },
  };
}
