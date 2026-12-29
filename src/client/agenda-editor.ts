import {
  findUnplaced,
  moveItemInAgenda,
  placeProgramInAgenda,
  placeServiceInAgenda,
  removeItemFromAgenda,
  replaceAgendaItemId,
  setCanceledInAgenda,
  unplaceProgramInAgenda,
  updateServiceInAgenda,
  type WorkingAgenda,
  type WorkingItem,
} from "./agenda-calendar-model";
import {
  draftStatus,
  editDraft,
  hasErrors,
  dropTypedTimes,
  isDirty,
  itemLabel,
  programInput,
  rebaseDraft,
  removedItemMessage,
  serviceInput,
  startDraft,
  type AgendaDraft,
  type DraftFields,
} from "./agenda-draft";
import {
  AgendaSession,
  keyOf,
  RemovedItemError,
  SessionPlacedError,
  UnsendableChangeError,
  type Change,
  type Outcome,
  type ServiceBlock,
  type SessionPlacement,
  type Times,
  type UndoAction,
} from "./agenda-session";
import { withoutKey } from "./without-key";

const autosaveDelayMs = 300;
export const temporaryIdPrefix = "optimistic:";

/** What the page showing the editor lets it do. */
type EditorPage = {
  openItem: (itemId: string | null, takeFocus?: boolean) => void;
  openItemId: () => string | null;
};

/** The open editor already explains why the draft cannot be saved, so it adds no failure. */
class UnsavableDraftError extends UnsendableChangeError {}

/**
 * Edits one event's working agenda: drafts, saves in order, Undo and publication.
 * It belongs to one event, so an answer that arrives after an event switch still
 * reaches the event it was meant for.
 */
export class AgendaEditor extends AgendaSession {
  private page: EditorPage | undefined;
  private autosaveTimer: number | undefined;

  /** Leaving inside the autosave delay still saves the edit, to the event it was typed in. */
  attach(page: EditorPage) {
    this.page = page;
    // A draft waits while its item saves, possibly from an earlier visit to this event.
    const unsubscribe = this.writes.subscribe(() => this.scheduleAutosave());
    return () => {
      unsubscribe();
      this.page = undefined;
      window.clearTimeout(this.autosaveTimer);
      this.saveReadyDrafts({ leaving: true });
    };
  }

  edit(item: WorkingItem, change: Partial<DraftFields>) {
    const current = this.draftStatuses().find(
      ({ draft }) => draft.itemId === item.id,
    )?.draft;
    this.setDraft(editDraft(current ?? startDraft(item), change));
    this.update({ publishNotice: undefined });
    this.scheduleAutosave();
  }

  /** The person has seen both versions, so theirs is saved on top of the current one. */
  keepDraft(item: WorkingItem, draft: AgendaDraft) {
    this.setDraft(rebaseDraft(draft, item));
    void this.saveDraft(item.id);
  }

  async saveDraft(itemId: string): Promise<void> {
    const change = { itemId, kind: "draft" } as const;
    this.writes.resolveFailure(keyOf(change));
    this.update({
      draftFailures: withoutKey(this.state.draftFailures, itemId),
    });
    let undo: UndoAction | undefined;
    const outcome = await this.writes.queue.write(itemId, async () => {
      undo = await this.sendDraft(itemId);
    });
    this.refreshWhenIdle();
    const draft = this.state.drafts[itemId];
    if (outcome.status === "saved") {
      if (undo) this.update({ undo });
    } else if (!this.page && draft) {
      // No page shows this draft any more, so the event keeps the failure for the next visit.
      this.keepFailure(change, draft.label, outcome, () => {
        void this.saveDraft(itemId);
      });
    } else if (
      outcome.status === "failed" &&
      !(outcome.error instanceof UnsavableDraftError)
    ) {
      this.update({
        draftFailures: {
          ...this.state.draftFailures,
          [itemId]: outcome.error.message,
        },
      });
    }
  }

  drag(item: WorkingItem, times: Times, revert: () => void) {
    const replaces = this.state.drafts[item.id]?.fields;
    void this.move(
      { item, replaces },
      { ...times, roomId: item.roomId },
      revert,
    );
  }

  async move(
    { item, revision = item.revision, recordUndo = true, replaces }: Change,
    to: Times & { roomId: string | null },
    revert?: () => void,
  ): Outcome {
    const input = {
      slug: this.event.slug,
      agendaItemId: item.id,
      roomId: to.roomId,
      startsAtLocal: to.startsAtLocal,
      endsAtLocal: to.endsAtLocal,
    };
    const change = { itemId: item.id, kind: "move" } as const;
    const outcome = await this.write(
      change,
      (agenda) => moveItemInAgenda(agenda, input),
      () =>
        this.sendVersioned(item.id, revision, async (expectedRevision) => {
          const saved = await this.event.agendas.move.mutate({
            ...input,
            expectedRevision,
          });
          const draft = this.state.drafts[item.id];
          if (draft && replaces) this.setDraft(dropTypedTimes(draft, replaces));
          return saved;
        }),
    );
    if (outcome.status !== "saved") {
      revert?.();
      this.keepFailure(change, itemLabel(item), outcome, () => {
        void this.move({ item, revision, recordUndo, replaces }, to, revert);
      });
      return outcome;
    }
    if (recordUndo) {
      this.update({ undo: this.moveUndo(item, outcome.value.revision) });
    }
    return outcome;
  }

  async setCanceled(
    { item, revision = item.revision, recordUndo = true }: Change,
    canceled: boolean,
  ): Outcome {
    const { cancel, restore } = this.event.agendas;
    const change = { itemId: item.id, kind: "cancel" } as const;
    const outcome = await this.write(
      change,
      (agenda) => setCanceledInAgenda(agenda, item.id, canceled),
      () =>
        this.sendVersioned(item.id, revision, (expectedRevision) =>
          (canceled ? cancel : restore).mutate({
            slug: this.event.slug,
            agendaItemId: item.id,
            expectedRevision,
          }),
        ),
    );
    if (outcome.status !== "saved") {
      this.keepFailure(change, itemLabel(item), outcome, () => {
        void this.setCanceled({ item, revision, recordUndo }, canceled);
      });
      return outcome;
    }
    // Someone else's change already did this, and an Undo would reverse theirs.
    if (recordUndo && outcome.value.changed) {
      this.offerUndo(
        canceled ? "Placement canceled" : "Placement restored",
        () =>
          this.setCanceled(
            { item, revision: outcome.value.revision, recordUndo: false },
            !canceled,
          ),
      );
    }
    return outcome;
  }

  async remove({
    item,
    revision = item.revision,
    recordUndo = true,
  }: Change): Outcome {
    const { unplaceProgram, removeService } = this.event.agendas;
    const isSession = item.kind === "program";
    let unplacedRevision: number | undefined;
    const change = { itemId: item.id, kind: "remove" } as const;
    const outcome = await this.write<object>(
      change,
      (agenda) =>
        isSession
          ? unplaceProgramInAgenda(agenda, item.id)
          : removeItemFromAgenda(agenda, item.id),
      async () => {
        const input = {
          slug: this.event.slug,
          agendaItemId: item.id,
          expectedRevision: this.writes.latestOwnRevision(item.id, revision),
        };
        if (!isSession) return removeService.mutate(input);
        const saved = await unplaceProgram.mutate(input);
        unplacedRevision = saved.revision;
        if (item.programItemId) {
          this.writes.recordAccepted(
            item.programItemId,
            input.expectedRevision,
            saved.revision,
          );
        }
        return saved;
      },
    );
    if (outcome.status !== "saved") {
      this.keepFailure(change, itemLabel(item), outcome, () => {
        void this.remove({ item, revision, recordUndo });
      });
      return outcome;
    }
    this.dropDraft(item.id);
    this.writes.resolveItem(item.id);
    if (this.page?.openItemId() === item.id) this.page.openItem(null);
    if (recordUndo) {
      this.offerUndo(
        isSession
          ? "Program item returned to unplaced"
          : "Service block deleted",
        () => this.putBack(item, unplacedRevision),
      );
    }
    return outcome;
  }

  /** Every try of one block sends the same id, so the server adds it once and one success clears the failure. */
  placeService(
    block: ServiceBlock,
    recordUndo = true,
    agendaItemId: string = crypto.randomUUID(),
  ): Outcome {
    const input = { slug: this.event.slug, agendaItemId, ...block };
    return this.place(
      {
        label: block.title,
        added: "Service block added",
        recordUndo,
        attempt: agendaItemId,
        retry: () => void this.placeService(block, recordUndo, agendaItemId),
      },
      (agenda, temporaryId) =>
        // Its answer was lost, and the agenda was read again since.
        agenda.items.some(({ id }) => id === agendaItemId)
          ? agenda
          : placeServiceInAgenda(agenda, { ...input, temporaryId }),
      () => this.event.agendas.placeService.mutate(input),
    );
  }

  /** Every try says which version the person saw at the drop, so none can place a session that someone returned since. */
  placeSession(
    placement: SessionPlacement,
    recordUndo = true,
    triedRevision?: number,
  ): Outcome {
    const { canceled, ...sent } = placement;
    const { programItemId } = placement;
    const input = { slug: this.event.slug, ...sent };
    const agenda = this.agenda();
    const session = agenda && findUnplaced(agenda, programItemId);
    const seenRevision =
      triedRevision ?? placement.expectedRevision ?? session?.unplacedRevision;
    const change = { itemId: programItemId, kind: "place" } as const;
    if (seenRevision === undefined) {
      const error = new SessionPlacedError();
      const refused = { status: "failed", error } as const;
      const placed = agenda?.items.find(
        (item) => item.programItemId === programItemId,
      );
      const label = placed ? itemLabel(placed) : "Session";
      this.keepFailure(change, label, refused, () => undefined);
      return Promise.resolve(refused);
    }
    return this.place(
      {
        label: session?.title ?? "Session",
        added: "Program item placed",
        recordUndo,
        attempt: programItemId,
        retry: () =>
          void this.placeSession(placement, recordUndo, seenRevision),
      },
      (agenda, temporaryId) => {
        // An earlier placement of this session may have been accepted while this one waited.
        if (!findUnplaced(agenda, programItemId))
          throw new SessionPlacedError();
        return placeProgramInAgenda(agenda, {
          ...input,
          temporaryId,
          canceled: canceled ?? false,
        });
      },
      () =>
        this.event.agendas.placeProgram.mutate({
          ...input,
          // The return it followed may have been answered since.
          seenRevision: this.writes.latestOwnRevision(
            programItemId,
            seenRevision,
          ),
        }),
    );
  }

  readonly undo = async () => {
    const action = this.state.undo;
    if (!action) return;
    this.dismissUndo();
    // An Undo that fails is kept with the other failed changes, which offer Retry.
    await action.run();
  };
  readonly dismissUndo = () => this.update({ undo: undefined });

  /** Publishes what is accepted once every edit made before the click is saved. */
  readonly publish = async () => {
    this.update({ publishNotice: undefined });
    const statuses = this.draftStatuses();
    const blocked = statuses.find(({ problem }) => problem);
    if (blocked) {
      this.update({
        publishNotice: `“${blocked.draft.label}” has changes that are not saved. ${blocked.problem ?? ""} Nothing was published.`,
      });
      if (blocked.item) this.page?.openItem(blocked.item.id, true);
      return;
    }
    if (this.writes.getState().failures.length > 0) {
      this.update({
        publishNotice:
          "A change did not save. Retry or discard it first. Nothing was published.",
      });
      return;
    }
    this.update({ publishing: true });
    this.saveReadyDrafts({ alsoWhileSaving: true });
    const outcome = await this.writes.queue.publish(async () => {
      await this.stopRefetch();
      const agenda = this.agenda();
      if (!agenda) throw new Error("The working agenda is unavailable.");
      return this.event.agendas.publish.mutate({
        slug: this.event.slug,
        expectedRevision: agenda.revision,
      });
    });
    this.refreshWhenIdle();
    this.update({ publishing: false });
    if (outcome.status === "saved") {
      this.event.onPublished();
      return;
    }
    this.update({
      publishNotice:
        outcome.status === "failed"
          ? outcome.error.message
          : "An earlier change did not save, so nothing was published.",
    });
  };

  private scheduleAutosave() {
    window.clearTimeout(this.autosaveTimer);
    if (!this.page) return;
    this.autosaveTimer = window.setTimeout(
      () => this.saveReadyDrafts(),
      autosaveDelayMs,
    );
  }

  /** Leaving also sends drafts that failed or conflict, so the event keeps the ones that cannot be saved. */
  private saveReadyDrafts({ alsoWhileSaving = false, leaving = false } = {}) {
    for (const { draft, errors, problem, saving } of this.draftStatuses()) {
      const ready = !problem || (leaving && !hasErrors(errors));
      if (isDirty(draft) && ready && (alsoWhileSaving || leaving || !saving)) {
        void this.saveDraft(draft.itemId);
      }
    }
  }

  /** Reads the newest draft when its turn comes, and offers Undo for a moved session. */
  private async sendDraft(itemId: string): Promise<UndoAction | undefined> {
    await this.stopRefetch();
    const stored = this.state.drafts[itemId];
    if (!stored || !isDirty(stored)) return undefined;
    const agenda = this.agenda();
    if (!agenda) throw new RemovedItemError();
    const { conflict, draft, errors, item, problem } = draftStatus(
      stored,
      agenda,
      {
        failure: undefined,
        saving: false,
        isOwnVersion: (own, current) => this.isOwnVersion(own, current),
      },
    );
    if (!item) throw new RemovedItemError();
    if (conflict || hasErrors(errors)) throw new UnsavableDraftError(problem);
    const { agendas, slug } = this.event;
    const target = {
      slug,
      agendaItemId: itemId,
      expectedRevision: draft.base.revision,
    };
    if (draft.kind === "service") {
      const input = { ...target, ...serviceInput(draft) };
      const saved = await this.sendSnapshot(draft, () =>
        this.showWhile(
          itemId,
          (current) => updateServiceInAgenda(current, input),
          () => agendas.updateService.mutate(input),
        ),
      );
      this.followOwnWrite(itemId, draft.base.revision, saved.revision);
      return undefined;
    }
    const input = { ...target, ...programInput(draft) };
    const saved = await this.sendSnapshot(draft, () =>
      this.showWhile(
        itemId,
        (current) => moveItemInAgenda(current, input),
        () => agendas.move.mutate(input),
      ),
    );
    this.followOwnWrite(itemId, draft.base.revision, saved.revision);
    return this.moveUndo(item, saved.revision);
  }

  private async place(
    placement: {
      label: string;
      added: string;
      recordUndo: boolean;
      /** The same for every try of one placement: the session's id, or the new block's. */
      attempt: string;
      retry: () => void;
    },
    show: (agenda: WorkingAgenda, temporaryId: string) => WorkingAgenda,
    send: () => Promise<{ id: string; revision: number }>,
  ): Outcome {
    const temporaryId = `${temporaryIdPrefix}${placement.attempt}`;
    const openBefore = this.page?.openItemId();
    const change = { itemId: placement.attempt, kind: "place" } as const;
    const outcome = await this.write(
      change,
      (agenda) => show(agenda, temporaryId),
      async () => {
        const created = await send();
        this.changeAgenda((agenda) =>
          replaceAgendaItemId(agenda, temporaryId, created),
        );
        return created;
      },
    );
    if (outcome.status !== "saved") {
      this.keepFailure(change, placement.label, outcome, placement.retry);
      return outcome;
    }
    const { id, revision } = outcome.value;
    // Someone who opened another item while this one saved keeps that item open.
    if (this.page?.openItemId() === openBefore) this.page?.openItem(id);
    if (placement.recordUndo) {
      this.offerUndo(placement.added, () => this.removePlaced(id, revision));
    }
    return outcome;
  }

  private async removePlaced(id: string, revision: number): Outcome {
    const item = this.agenda()?.items.find((candidate) => candidate.id === id);
    if (item) return this.remove({ item, revision, recordUndo: false });
    // Someone else removed it, so there is nothing left to undo.
    this.update({ publishNotice: removedItemMessage });
    return { status: "failed", error: new RemovedItemError() };
  }

  private putBack(item: WorkingItem, unplacedRevision?: number): Outcome {
    const { startsAtLocal, endsAtLocal, roomId } = item;
    const times = { startsAtLocal, endsAtLocal };
    if (item.programItemId) {
      return this.placeSession(
        {
          programItemId: item.programItemId,
          roomId,
          ...times,
          canceled: item.canceled,
          ...(unplacedRevision ? { expectedRevision: unplacedRevision } : {}),
        },
        false,
      );
    }
    return this.placeService(
      {
        title: item.serviceTitle ?? "",
        scope: roomId ? { type: "room", roomId } : { type: "event" },
        ...times,
      },
      false,
    );
  }

  private offerUndo(label: string, run: () => Outcome) {
    this.update({ undo: { label, run } });
  }

  private moveUndo(before: WorkingItem, revision: number): UndoAction {
    return {
      label: "Move saved",
      run: () =>
        this.move({ item: before, revision, recordUndo: false }, before),
    };
  }
}
