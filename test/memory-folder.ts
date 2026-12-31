import { mkdtempSync, rmSync, statfsSync } from "node:fs";

const memoryFolder = "/dev/shm";
// A full run was measured to peak at 43 MB for the browser tests and 104 MB for
// the unit tests at one worker per core, so 1 GiB is a wide margin.
const neededBytes = 1024 ** 3;
// A runtime process that is still stopping can write to the folder during its removal.
const removalRetries = 5;

/**
 * Makes a folder for test databases in Linux's in-memory folder, which has no
 * disk to wait for, and removes it when this process exits. A computer without
 * one, with a small one such as a container's 64 MB, or with one it may not write
 * to, gets none: the tests run without it, only slower on a busy disk.
 */
export function createMemoryFolder(prefix: string): string | undefined {
  let folder: string;
  try {
    const { bavail, bsize } = statfsSync(memoryFolder);
    if (bavail * bsize < neededBytes) return undefined;
    folder = mkdtempSync(`${memoryFolder}/${prefix}-`);
  } catch {
    return undefined;
  }
  process.on("exit", () =>
    rmSync(folder, {
      recursive: true,
      force: true,
      maxRetries: removalRetries,
    }),
  );
  return folder;
}
