import type { QueryClient } from "@tanstack/react-query";
import type { TRPCClient } from "@trpc/client";

import type { AppRouter } from "../server/trpc";

import type { WorkingAgenda, WorkingItem } from "./agenda-calendar-model";
import {
  draftStatus,
  rebaseDraft,
  removedItemMessage,
  unsavedGroups,
  type AgendaDraft,
  type DraftFields,
  type DraftStatus,
} from "./agenda-draft";
import type { AgendaEventWrites } from "./agenda-event-writes";
import type { WriteOutcome } from "./agenda-write-queue";
import { withoutKey } from "./without-key";

export type Outcome = Promise<WriteOutcome<unknown>>;
export type UndoAction = { label: string; run: () => Outcome };

export type Times = { startsAtLocal: string; endsAtLocal: string };
export type ServiceBlock = Times & {
  title: string;
  scope: { type: "event" } | { type: "room"; roomId: string };
};
export type SessionPlacement = Times & {
  programItemId: string;
  roomId: string | null;
  expectedRevision?: number;
  /** An Undo shows the session as it will come back. The server keeps this itself. */
  canceled?: boolean;
};
export type Change = {
  item: WorkingItem;
  /** The version the person saw. */
  revision?: number;
  recordUndo?: boolean;
  /** Typed times that this drag replaces once it is accepted. */
  replaces?: DraftFields | undefined;
};

export type AgendaEditorState = {
  drafts: Record<string, AgendaDraft>;
  draftFailures: Record<string, string>;
  undo: UndoAction | undefined;
  publishNotice: string | undefined;
  publishing: boolean;
};

/** Names one kind of change to one item, so a newer attempt replaces a failed older one. */
export type ChangeKey = {
  itemId: string;
  kind: "place" | "move" | "cancel" | "remove" | "draft";
};

/** A change that would fail again unchanged, so it is offered no Retry. */
export class UnsendableChangeError extends Error {}

export class RemovedItemError extends UnsendableChangeError {
  message = removedItemMessage;
}

export class SessionPlacedError extends UnsendableChangeError {
  message = "This session is already on the agenda.";
}

/** The shown agenda of one event and the drafts and Undo of the page that shows it. */
export class AgendaSession {
  protected state: AgendaEditorState = {
    drafts: {},
    draftFailures: {},
    undo: undefined,
    publishNotice: undefined,
    publishing: false,
  };
  private listeners = new Set<() => void>();

  constructor(
    protected readonly event: {
      slug: string;
      agendas: TRPCClient<AppRouter>["agendas"];
      queryClient: QueryClient;
      writes: AgendaEventWrites;
      workingKey: readonly unknown[];
      onPublished: () => void;
    },
  ) {}

  readonly getState = () => this.state;
  readonly subscribe = (listener: () => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };
  readonly isIdle = () => this.writes.isIdle();

  get writes(): AgendaEventWrites {
    return this.event.writes;
  }

  protected update(change: Partial<AgendaEditorState>) {
    this.state = { ...this.state, ...change };
    for (const listener of this.listeners) listener();
  }

  protected setDraft(draft: AgendaDraft) {
    this.update({ drafts: { ...this.state.drafts, [draft.itemId]: draft } });
  }

  draftStatuses(agenda = this.agenda()): DraftStatus[] {
    if (!agenda) return [];
    return Object.values(this.state.drafts).map((draft) =>
      draftStatus(draft, agenda, {
        failure: this.state.draftFailures[draft.itemId],
        saving: this.writes.getState().pendingItemIds.includes(draft.itemId),
        isOwnVersion: (stored, item) => this.isOwnVersion(stored, item),
      }),
    );
  }

  readonly dropDraft = (itemId: string) => {
    this.update({
      drafts: withoutKey(this.state.drafts, itemId),
      draftFailures: withoutKey(this.state.draftFailures, itemId),
    });
  };

  protected async write<T>(
    change: ChangeKey,
    show: (agenda: WorkingAgenda) => WorkingAgenda,
    send: () => Promise<T>,
  ): Promise<WriteOutcome<T>> {
    this.writes.resolveFailure(keyOf(change));
    const outcome = await this.writes.queue.write(change.itemId, async () => {
      await this.stopRefetch();
      return this.showWhile(change.itemId, show, send);
    });
    this.refreshWhenIdle();
    return outcome;
  }

  /** Shows the change at once, and takes it back if the server does not accept it. */
  protected async showWhile<T>(
    itemId: string,
    show: (agenda: WorkingAgenda) => WorkingAgenda,
    send: () => Promise<T>,
  ): Promise<T> {
    const previous = this.agenda();
    this.changeAgenda(show);
    try {
      return await send();
    } catch (error: unknown) {
      if (previous) this.changeAgenda(() => previous);
      const item = previous?.items.find(({ id }) => id === itemId);
      if (item) this.writes.recordFailed(itemId, item.revision);
      throw error;
    }
  }

  /** `changed` is false when the item was already in the asked state, perhaps by someone else's change. */
  protected async sendVersioned<
    T extends { revision: number; changed?: boolean },
  >(
    itemId: string,
    seenRevision: number,
    send: (expectedRevision: number) => Promise<T>,
  ): Promise<T> {
    const expectedRevision = this.writes.latestOwnRevision(
      itemId,
      seenRevision,
    );
    const saved = await send(expectedRevision);
    if (saved.changed === false) {
      this.writes.recordFailed(itemId, expectedRevision);
    } else {
      this.followOwnWrite(itemId, expectedRevision, saved.revision);
    }
    return saved;
  }

  protected followOwnWrite(itemId: string, from: number, to: number) {
    this.writes.recordAccepted(itemId, from, to);
    this.changeAgenda((agenda) => ({
      ...agenda,
      items: agenda.items.map((item) =>
        item.id === itemId ? { ...item, revision: to } : item,
      ),
    }));
    const item = this.agenda()?.items.find(({ id }) => id === itemId);
    const draft = this.state.drafts[itemId];
    if (item && draft && this.isOwnVersion(draft, item)) {
      this.setDraft(rebaseDraft(draft, item));
    }
  }

  /** Whether only our own writes lie between the draft and the item, so nothing in it is unseen. */
  protected isOwnVersion(draft: AgendaDraft, item: WorkingItem): boolean {
    return (
      this.writes.latestOwnRevision(item.id, draft.base.revision) ===
      item.revision
    );
  }

  /** Remembers what was sent, so words typed back to the old value while it saves still count as an edit. */
  protected async sendSnapshot<T>(
    draft: AgendaDraft,
    send: () => Promise<T>,
  ): Promise<T> {
    this.setDraft({ ...draft, sent: [...draft.sent, draft.fields] });
    try {
      const saved = await send();
      const times = unsavedGroups(draft).includes("when");
      if (times) {
        this.writes.resolveFailure(
          keyOf({ itemId: draft.itemId, kind: "move" }),
        );
      }
      return saved;
    } catch (error: unknown) {
      const current = this.state.drafts[draft.itemId];
      if (current && error instanceof Error && isRefused(error)) {
        this.setDraft({ ...current, sent: draft.sent });
      }
      throw error;
    }
  }

  /** Keeps a change that did not save until the person retries or discards it. */
  protected keepFailure(
    change: ChangeKey,
    label: string,
    outcome: WriteOutcome<unknown>,
    retry: () => void,
  ) {
    if (outcome.status === "saved") return;
    const failed = outcome.status === "failed";
    this.writes.addFailure({
      key: keyOf(change),
      itemId: change.itemId,
      message: failed
        ? `“${label}”: ${outcome.error.message}`
        : `“${label}”: this change was not sent because an earlier one did not save.`,
      retry: failed && isRefused(outcome.error) ? undefined : retry,
    });
  }

  protected agenda(): WorkingAgenda | undefined {
    return this.event.queryClient.getQueryData<WorkingAgenda>(
      this.event.workingKey,
    );
  }

  protected changeAgenda(change: (agenda: WorkingAgenda) => WorkingAgenda) {
    this.event.queryClient.setQueryData<WorkingAgenda>(
      this.event.workingKey,
      (current) => (current ? change(current) : current),
    );
  }

  protected stopRefetch() {
    return this.event.queryClient.cancelQueries({
      queryKey: this.event.workingKey,
    });
  }

  protected refreshWhenIdle() {
    if (!this.writes.isIdle()) return;
    void this.event.queryClient.invalidateQueries({
      queryKey: this.event.workingKey,
    });
  }
}

export function keyOf({ itemId, kind }: ChangeKey): string {
  return `${itemId}:${kind}`;
}

/** The server answered and said no, so sending the same request again cannot succeed. */
export function isRefused(error: Error): boolean {
  if (error instanceof UnsendableChangeError) return true;
  const data = "data" in error ? error.data : undefined;
  return (
    typeof data === "object" &&
    data !== null &&
    "httpStatus" in data &&
    typeof data.httpStatus === "number" &&
    data.httpStatus < 500
  );
}
