import { createMemoryFolder } from "../memory-folder";

/**
 * Where the browser tests' server keeps its database and files. The server waits
 * for the disk on every write, and nothing else in it runs meanwhile, so other
 * work's disk writes hold even a page's reads for seconds. A computer without
 * room in memory keeps the project's own folder.
 *
 * The first call, in the process that starts the server and the workers, chooses
 * for all of them through the environment. The room left changes during a run, so
 * a second choice could name a folder the server does not use.
 */
export function stateFolder(): string {
  if (process.env.E2E_STATE_FOLDER) return process.env.E2E_STATE_FOLDER;

  const folder = createMemoryFolder("openboard-e2e") ?? ".wrangler/e2e-final";
  process.env.E2E_STATE_FOLDER = folder;
  return folder;
}
