import { z } from "zod";

export type LocalProposalFile = {
  uploadId: string;
  fileName: string;
  contentType: string;
  bytes: ArrayBuffer;
};

export type ProposalFileStore = {
  save: (fieldKey: string, file: LocalProposalFile) => Promise<void>;
  remove: (fieldKey: string) => Promise<void>;
};

const DATABASE = "openboard-proposal-files";
const STORE = "files";

const storedRecordSchema = z.union([
  z.object({
    uploadId: z.uuid(),
    fileName: z.string(),
    contentType: z.string(),
    bytes: z.instanceof(ArrayBuffer),
  }),
  // Written by releases that stored the File itself.
  z.object({ uploadId: z.uuid(), file: z.instanceof(File) }),
]);

export function proposalFileStore(draftId: string): ProposalFileStore {
  return {
    // WebKit refuses to store File objects in private windows but takes the
    // same bytes as an ArrayBuffer.
    save: (fieldKey, file) =>
      write((store) => store.put(file, `${draftId}:${fieldKey}`)),
    remove: (fieldKey) =>
      write((store) => store.delete(`${draftId}:${fieldKey}`)),
  };
}

export async function loadProposalFiles(
  draftId: string,
): Promise<Record<string, LocalProposalFile>> {
  const database = await openDatabase();
  try {
    const store = database.transaction(STORE).objectStore(STORE);
    const range = draftRange(draftId);
    const [keys, values] = await Promise.all([
      settled(store.getAllKeys(range)),
      settled<unknown[]>(store.getAll(range)),
    ]);
    const files: Record<string, LocalProposalFile> = {};
    for (const [index, value] of values.entries()) {
      const key = keys[index];
      const record = storedRecordSchema.safeParse(value);
      if (!record.success || typeof key !== "string") continue;
      const fieldKey = key.slice(draftId.length + 1);
      files[fieldKey] =
        "file" in record.data
          ? {
              uploadId: record.data.uploadId,
              fileName: record.data.file.name,
              contentType: record.data.file.type,
              bytes: await record.data.file.arrayBuffer(),
            }
          : record.data;
    }
    return files;
  } finally {
    database.close();
  }
}

export function deleteProposalFiles(draftId: string): Promise<void> {
  return write((store) => store.delete(draftRange(draftId)));
}

function draftRange(draftId: string): IDBKeyRange {
  return IDBKeyRange.bound(`${draftId}:`, `${draftId}:\uffff`);
}

async function write(
  change: (store: IDBObjectStore) => IDBRequest,
): Promise<void> {
  const database = await openDatabase();
  try {
    await new Promise<void>((resolve, reject) => {
      const transaction = database.transaction(STORE, "readwrite");
      const fail = () =>
        reject(
          transaction.error ?? new Error("This browser refused the change."),
        );
      transaction.oncomplete = () => resolve();
      transaction.onerror = fail;
      // A full disk aborts at commit without an error event.
      transaction.onabort = fail;
      change(transaction.objectStore(STORE));
    });
  } finally {
    database.close();
  }
}

function openDatabase(): Promise<IDBDatabase> {
  const request = indexedDB.open(DATABASE, 1);
  request.onupgradeneeded = () => {
    request.result.createObjectStore(STORE);
  };
  return settled(request);
}

function settled<Value>(request: IDBRequest<Value>): Promise<Value> {
  return new Promise((resolve, reject) => {
    request.onsuccess = () => resolve(request.result);
    request.onerror = () =>
      reject(request.error ?? new Error("Browser storage is unavailable."));
  });
}
