import { existsSync, mkdtempSync, rmSync, statfsSync } from "node:fs";

const memoryFolder = "/dev/shm";
// A full run's folder was measured to peak at 43 MB, so 1 GiB is a wide margin.
const neededBytes = 1024 ** 3;

/**
 * Where the browser tests' server keeps its database and files. The server waits
 * for the disk on every write, and nothing else in it runs meanwhile, so other
 * work's disk writes hold even a page's reads for seconds. Linux's in-memory
 * folder has no disk to wait for. A computer without one, or with a small one
 * such as a container's 64 MB, keeps the project's own folder.
 *
 * The first call, in the process that starts the server and the workers, chooses
 * for all of them through the environment. The room left changes during a run, so
 * a second choice could name a folder the server does not use.
 */
export function stateFolder(): string {
  if (process.env.E2E_STATE_FOLDER) return process.env.E2E_STATE_FOLDER;

  const inMemory = hasRoom();
  const folder = inMemory
    ? mkdtempSync(`${memoryFolder}/openboard-e2e-`)
    : ".wrangler/e2e-final";
  process.env.E2E_STATE_FOLDER = folder;
  if (inMemory) {
    process.on("exit", () =>
      rmSync(folder, { recursive: true, force: true, maxRetries: 5 }),
    );
  }
  return folder;
}

function hasRoom() {
  if (!existsSync(memoryFolder)) return false;
  const { bavail, bsize } = statfsSync(memoryFolder);
  return bavail * bsize >= neededBytes;
}
