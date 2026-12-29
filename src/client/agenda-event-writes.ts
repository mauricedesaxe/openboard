import { createContext, useContext } from "react";

import { unconfirmedRevision } from "./agenda-calendar-model";
import { createAgendaWriteQueue } from "./agenda-write-queue";

/** A change that did not save. It blocks publication until it is retried, replaced or discarded. */
export type FailedChange = {
  key: string;
  itemId: string;
  message: string;
  retry: (() => void) | undefined;
};

export type EventWritesState = {
  pendingItemIds: string[];
  failures: FailedChange[];
};

/**
 * The writes of one event that are running or did not save. It outlives the
 * page, so someone who leaves an event and returns cannot publish past them.
 */
export class AgendaEventWrites {
  private state: EventWritesState = { pendingItemIds: [], failures: [] };
  private listeners = new Set<() => void>();
  /** `item:revision` to the stored revision our own write turned it into, or fell back to when it failed. */
  private ownWrites = new Map<string, number>();
  readonly queue = createAgendaWriteQueue((pendingItemIds) =>
    this.update({ pendingItemIds }),
  );

  readonly getState = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly isIdle = () => this.queue.isIdle();

  /** A newer failure of the same change replaces the older one. */
  addFailure(failure: FailedChange) {
    this.update({
      failures: [
        ...this.state.failures.filter(({ key }) => key !== failure.key),
        failure,
      ],
    });
  }

  readonly resolveFailure = (key: string) => {
    this.resolveWhere((failure) => failure.key === key);
  };

  resolveItem(itemId: string) {
    this.resolveWhere((failure) => failure.itemId === itemId);
  }

  recordAccepted(itemId: string, from: number, to: number) {
    this.ownWrites.set(`${itemId}:${from}`, to);
    this.ownWrites.set(`${itemId}:${unconfirmedRevision(from)}`, to);
  }

  recordFailed(itemId: string, from: number) {
    this.ownWrites.set(`${itemId}:${unconfirmedRevision(from)}`, from);
  }

  /** Our own accepted writes are versions the person has seen, so later actions build on them. */
  latestOwnRevision(itemId: string, seenRevision: number): number {
    let latest = seenRevision;
    for (;;) {
      const next = this.ownWrites.get(`${itemId}:${latest}`);
      if (next === undefined) return latest;
      latest = next;
    }
  }

  private resolveWhere(resolved: (failure: FailedChange) => boolean) {
    const failures = this.state.failures.filter(
      (failure) => !resolved(failure),
    );
    if (failures.length < this.state.failures.length) this.update({ failures });
  }

  private update(change: Partial<EventWritesState>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }
}

export type AgendaWritesByEvent = Map<string, AgendaEventWrites>;

/** Provided once per signed-in session, so one account never sees another's unsaved changes. */
export const AgendaWritesContext = createContext<
  AgendaWritesByEvent | undefined
>(undefined);

export function useAgendaEventWrites(slug: string): AgendaEventWrites {
  const byEvent = useContext(AgendaWritesContext);
  if (!byEvent) throw new Error("Agenda writes are not provided.");
  let writes = byEvent.get(slug);
  if (!writes) {
    writes = new AgendaEventWrites();
    byEvent.set(slug, writes);
  }
  return writes;
}
