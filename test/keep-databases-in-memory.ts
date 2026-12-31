import { createMemoryFolder } from "./memory-folder";

/**
 * The test runtime creates its databases in the temporary folder and waits for
 * the disk on every write, so other work's disk writes push tests past their
 * time limit. A run that names its own TMPDIR keeps it.
 */
export default function keepDatabasesInMemory() {
  if (process.env.TMPDIR) return;

  const folder = createMemoryFolder("openboard-tests");
  if (folder) process.env.TMPDIR = folder;
}
