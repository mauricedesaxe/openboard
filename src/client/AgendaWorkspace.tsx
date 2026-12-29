import { useQuery, useQueryClient } from "@tanstack/react-query";
import {
  useEffect,
  useEffectEvent,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import type { RefObject } from "react";

import { AgendaCalendar } from "./AgendaCalendar";
import { AgendaHeader } from "./AgendaHeader";
import { AgendaInspector } from "./AgendaInspector";
import { AgendaPalette, newServicePaletteId } from "./AgendaPalette";
import { AgendaRepairs } from "./AgendaRepairs";
import { AgendaShare, AgendaShareUnavailable } from "./AgendaShare";
import { AgendaStatus } from "./AgendaStatus";
import { MutationStatus } from "./MutationStatus";
import { useAgendaAddress, type AgendaAddress } from "./agenda-address";
import {
  addLocalMinutes,
  toWorkingCalendarItem,
  type WorkingAgenda,
  type WorkingItem,
} from "./agenda-calendar-model";
import { isDirty } from "./agenda-draft";
import { AgendaEditor, temporaryIdPrefix } from "./agenda-editor";
import {
  useAgendaEventWrites,
  type AgendaEventWrites,
  type FailedChange,
} from "./agenda-event-writes";
import type { AgendaEditorState } from "./agenda-session";
import { trackBrowserEvent } from "./browser-telemetry";
import { useMediaQuery } from "./drawer-focus";
import { useTRPC, useTRPCClient } from "./trpc";

/** Mount with the event as its key: a new event starts with no draft, filter or Undo. */
export function AgendaWorkspace({ slug }: { slug: string }) {
  const { agenda, editor } = useAgendaEditor(slug);
  const settled = useSettledVisit(editor.writes);
  if (agenda.isPending) return <AgendaStatus label="Opening working agenda" />;
  if (!agenda.data) {
    return (
      <AgendaStatus
        label="Working agenda unavailable"
        detail={agenda.error.message}
      />
    );
  }
  if (!settled) return <AgendaStatus label="Saving your earlier changes" />;
  return <AgendaBoard agenda={agenda.data} editor={editor} slug={slug} />;
}

/** Changes from an earlier visit finish before this one starts, so nobody edits or publishes the values they replace. */
function useSettledVisit(writes: AgendaEventWrites): boolean {
  const idle = useSyncExternalStore(writes.subscribe, writes.isIdle);
  const [settled, setSettled] = useState(idle);
  if (idle && !settled) setSettled(true);
  return settled || idle;
}

function useAgendaEditor(slug: string) {
  const trpc = useTRPC();
  const trpcClient = useTRPCClient();
  const queryClient = useQueryClient();
  const writes = useAgendaEventWrites(slug);
  const [editor] = useState(
    () =>
      new AgendaEditor({
        slug,
        agendas: trpcClient.agendas,
        queryClient,
        writes,
        workingKey: trpc.agendas.working.queryKey({ slug }),
        onPublished: () => {
          trackBrowserEvent("agenda_published");
          void queryClient.invalidateQueries(
            trpc.agendas.publicationStatus.queryFilter({ slug }),
          );
        },
      }),
  );
  // A refetch during a write would replace the version that later writes build on.
  const agenda = useQuery(
    trpc.agendas.working.queryOptions(
      { slug },
      {
        refetchOnMount: editor.isIdle,
        refetchOnReconnect: editor.isIdle,
        refetchOnWindowFocus: editor.isIdle,
      },
    ),
  );
  return { agenda, editor };
}

function AgendaBoard({
  agenda,
  editor,
  slug,
}: {
  agenda: WorkingAgenda;
  editor: AgendaEditor;
  slug: string;
}) {
  const state = useSyncExternalStore(editor.subscribe, editor.getState);
  const { failures, pendingItemIds } = useSyncExternalStore(
    editor.writes.subscribe,
    editor.writes.getState,
  );
  const address = useAgendaAddress(agenda);
  const panels = useAgendaPanels(address);
  const paletteButton = useRef<HTMLButtonElement>(null);
  const pageHeading = useRef<HTMLHeadingElement>(null);
  const drafts = editor.draftStatuses(agenda);
  useEditorPage(editor, panels.openItem);
  useUnsavedWarning(
    pendingItemIds.length > 0 ||
      failures.length > 0 ||
      drafts.some(({ draft }) => isDirty(draft)),
  );
  return (
    <div className="page agenda-page">
      <AgendaHeader
        address={address}
        agenda={agenda}
        heading={pageHeading}
        onPublish={() => void editor.publish()}
        publishing={state.publishing}
        slug={slug}
      />
      <AgendaRepairs
        drafts={drafts}
        items={agenda.items}
        onDiscard={editor.dropDraft}
        onOpen={(itemId) => panels.openItem(itemId, true)}
        openItemId={address.itemId}
      />
      <PublishedShare slug={slug} />
      <EditorNotices editor={editor} failures={failures} state={state} />
      <button
        className="agenda-mobile-palette primary-button"
        onClick={panels.openPalette}
        ref={paletteButton}
        type="button"
      >
        Add to agenda
      </button>
      <AgendaColumns
        address={address}
        agenda={agenda}
        drafts={drafts}
        editor={editor}
        pageHeading={pageHeading}
        paletteButton={paletteButton}
        panels={panels}
        pendingItemIds={pendingItemIds}
      />
    </div>
  );
}

/** Which of the palette and the inspector is open. Opening one closes the other. */
function useAgendaPanels(address: AgendaAddress) {
  const [paletteOpen, setPaletteOpen] = useState(false);
  const [opening, setOpening] = useState({ count: 0, takeFocus: false });

  function openItem(itemId: string | null, takeFocus = false) {
    setPaletteOpen(false);
    if (itemId) {
      // A new count opens the inspector again, so asking for the open item also moves focus.
      setOpening(({ count }) => ({
        count: takeFocus ? count + 1 : count,
        takeFocus,
      }));
    }
    address.update({ item: itemId });
  }
  return {
    closePalette: () => setPaletteOpen(false),
    openItem,
    openPalette: () => {
      openItem(null);
      setPaletteOpen(true);
    },
    opening,
    paletteOpen,
  };
}

function AgendaColumns({
  address,
  agenda,
  drafts,
  editor,
  pageHeading,
  paletteButton,
  panels,
  pendingItemIds,
}: {
  address: AgendaAddress;
  agenda: WorkingAgenda;
  drafts: ReturnType<AgendaEditor["draftStatuses"]>;
  editor: AgendaEditor;
  pageHeading: RefObject<HTMLElement | null>;
  paletteButton: RefObject<HTMLElement | null>;
  panels: ReturnType<typeof useAgendaPanels>;
  pendingItemIds: string[];
}) {
  const drawerLayout = useMediaQuery("(max-width: 760px)");
  const selected = agenda.items.find((item) => item.id === address.itemId);
  const place = (paletteId: string, start: string, end: string) =>
    placeFromPalette(editor, address.roomId, paletteId, {
      startsAtLocal: start,
      endsAtLocal: end,
    });
  return (
    <div className={`agenda-workspace${selected ? " has-inspector" : ""}`}>
      <AgendaPalette
        drawerLayout={drawerLayout}
        onClose={panels.closePalette}
        onPlace={(paletteId) => {
          const start = `${address.visibleStart}T09:00`;
          panels.closePalette();
          place(paletteId, start, addLocalMinutes(start, 60));
        }}
        open={panels.paletteOpen}
        openButton={paletteButton}
        unplaced={agenda.unplacedProgramItems}
      />
      <WorkingCalendar
        address={address}
        agenda={agenda}
        editor={editor}
        onOpen={panels.openItem}
        onPlace={place}
      />
      {selected && (
        <SelectedItem
          key={`${selected.id}:${panels.opening.count}`}
          drafts={drafts}
          drawerLayout={drawerLayout}
          editor={editor}
          item={selected}
          onClose={() => panels.openItem(null)}
          pageHeading={pageHeading}
          rooms={agenda.rooms}
          saving={pendingItemIds.includes(selected.id)}
          takeFocus={drawerLayout || panels.opening.takeFocus}
        />
      )}
    </div>
  );
}

function placeFromPalette(
  editor: AgendaEditor,
  roomId: string,
  paletteId: string,
  times: { startsAtLocal: string; endsAtLocal: string },
) {
  if (paletteId === newServicePaletteId) {
    void editor.placeService({
      title: "New service block",
      scope: roomId ? { type: "room", roomId } : { type: "event" },
      ...times,
    });
    return;
  }
  void editor.placeSession({
    programItemId: paletteId,
    roomId: roomId || null,
    ...times,
  });
}

/** Connects the editor to the page only while its event is displayed. */
function useEditorPage(
  editor: AgendaEditor,
  openItem: (itemId: string | null, takeFocus?: boolean) => void,
) {
  const open = useEffectEvent(openItem);
  useEffect(
    () =>
      editor.attach({
        openItem: (itemId, takeFocus) => open(itemId, takeFocus),
        openItemId: () =>
          new URLSearchParams(window.location.search).get("item"),
      }),
    [editor],
  );
}

function useUnsavedWarning(unsaved: boolean) {
  useEffect(() => {
    if (!unsaved) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [unsaved]);
}

function PublishedShare({ slug }: { slug: string }) {
  const trpc = useTRPC();
  const status = useQuery(
    trpc.agendas.publicationStatus.queryOptions(
      { slug },
      { retry: false, refetchOnWindowFocus: false },
    ),
  );
  if (status.isError) {
    return <AgendaShareUnavailable onRetry={() => void status.refetch()} />;
  }
  return status.data ? (
    <AgendaShare slug={slug} revision={status.data.revision} />
  ) : null;
}

function EditorNotices({
  editor,
  failures,
  state: { publishNotice, undo },
}: {
  editor: AgendaEditor;
  failures: FailedChange[];
  state: AgendaEditorState;
}) {
  return (
    <>
      {publishNotice && <MutationStatus error={publishNotice} />}
      {failures.map(({ key, message, retry }) => (
        <div className="agenda-undo" key={key} role="alert">
          <span>{message}</span>
          {retry && (
            <button className="text-button" onClick={retry} type="button">
              Retry
            </button>
          )}
          <button
            className="text-button"
            onClick={() => editor.writes.resolveFailure(key)}
            type="button"
          >
            Discard change
          </button>
        </div>
      ))}
      {undo && (
        <div className="agenda-undo" role="status">
          <span>{undo.label}</span>
          <button
            className="text-button"
            onClick={() => void editor.undo()}
            type="button"
          >
            Undo
          </button>
          <button
            className="text-button"
            onClick={editor.dismissUndo}
            type="button"
          >
            Dismiss
          </button>
        </div>
      )}
    </>
  );
}

function WorkingCalendar({
  address,
  agenda,
  editor,
  onOpen,
  onPlace,
}: {
  address: AgendaAddress;
  agenda: WorkingAgenda;
  editor: AgendaEditor;
  onOpen: (itemId: string) => void;
  onPlace: (paletteId: string, start: string, end: string) => void;
}) {
  return (
    <AgendaCalendar
      editable
      endsOn={agenda.endsOn}
      items={agenda.items.map(toWorkingCalendarItem)}
      onCreateService={(start, end) => onPlace(newServicePaletteId, start, end)}
      onExternalDrop={onPlace}
      onMove={(id, startsAtLocal, endsAtLocal, revert) => {
        const item = agenda.items.find((candidate) => candidate.id === id);
        if (!item || id.startsWith(temporaryIdPrefix)) revert();
        else editor.drag(item, { startsAtLocal, endsAtLocal }, revert);
      }}
      onSelect={(id) => {
        if (!id.startsWith(temporaryIdPrefix)) onOpen(id);
      }}
      onVisibleStartChange={(start) => address.update({ start })}
      roomId={address.roomId}
      selectedId={address.itemId}
      startsOn={agenda.startsOn}
      timezone={agenda.timezone}
      view="calendar"
      visibleStart={address.visibleStart}
    />
  );
}

function SelectedItem({
  drafts,
  drawerLayout,
  editor,
  item,
  onClose,
  pageHeading,
  rooms,
  saving,
  takeFocus,
}: {
  drafts: ReturnType<AgendaEditor["draftStatuses"]>;
  drawerLayout: boolean;
  editor: AgendaEditor;
  item: WorkingItem;
  onClose: () => void;
  pageHeading: RefObject<HTMLElement | null>;
  rooms: WorkingAgenda["rooms"];
  saving: boolean;
  takeFocus: boolean;
}) {
  return (
    <AgendaInspector
      actions={{
        onCancel: () => void editor.setCanceled({ item }, !item.canceled),
        onDiscard: () => editor.dropDraft(item.id),
        onEdit: (change) => editor.edit(item, change),
        onKeepDraft: (draft) => editor.keepDraft(item, draft),
        onRemove: () => void editor.remove({ item }),
        onSave: () => void editor.saveDraft(item.id),
      }}
      busy={saving}
      drawerLayout={drawerLayout}
      item={item}
      onClose={onClose}
      pageHeading={pageHeading}
      rooms={rooms}
      status={drafts.find(({ draft }) => draft.itemId === item.id)}
      takeFocus={takeFocus}
    />
  );
}
