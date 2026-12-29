export type WriteOutcome<T> =
  | { status: "saved"; value: T }
  | { status: "failed"; error: Error }
  | { status: "skipped" };

type QueueEntry = { itemId: string | undefined; blocked: boolean };

/**
 * Sends agenda writes one at a time, in the order they were made.
 * A write is skipped when an earlier write it builds on did not save: the same
 * item for an item write, any item for a publication.
 */
export function createAgendaWriteQueue(
  onChange: (pendingItemIds: string[]) => void,
) {
  let tail: Promise<unknown> = Promise.resolve();
  let entries: QueueEntry[] = [];

  function notify() {
    onChange(entries.flatMap((entry) => entry.itemId ?? []));
  }

  function add<T>(
    itemId: string | undefined,
    buildsOn: (entry: QueueEntry) => boolean,
    task: () => Promise<T>,
  ): Promise<WriteOutcome<T>> {
    const earlier = entries.filter(buildsOn);
    const entry: QueueEntry = { itemId, blocked: false };
    entries = [...entries, entry];
    notify();
    const outcome = tail.then(async (): Promise<WriteOutcome<T>> => {
      let result: WriteOutcome<T>;
      if (earlier.some((candidate) => candidate.blocked)) {
        result = { status: "skipped" };
      } else {
        try {
          result = { status: "saved", value: await task() };
        } catch (error: unknown) {
          result = {
            status: "failed",
            error: error instanceof Error ? error : new Error(String(error)),
          };
        }
      }
      entry.blocked = result.status !== "saved";
      entries = entries.filter((candidate) => candidate !== entry);
      notify();
      return result;
    });
    tail = outcome;
    return outcome;
  }

  return {
    isIdle: () => entries.length === 0,
    write: <T>(itemId: string, task: () => Promise<T>) =>
      add(itemId, (entry) => entry.itemId === itemId, task),
    publish: <T>(task: () => Promise<T>) => add(undefined, () => true, task),
  };
}
