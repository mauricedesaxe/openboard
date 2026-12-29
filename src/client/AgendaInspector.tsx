import { useId, useRef } from "react";
import type { FormEvent, RefObject } from "react";

import type { WorkingAgenda, WorkingItem } from "./agenda-calendar-model";
import {
  changedGroups,
  fieldsOfItem,
  hasErrors,
  startDraft,
  unsavedGroups,
  type AgendaDraft,
  type DraftErrors,
  type DraftFields,
  type DraftGroup,
  type DraftStatus,
} from "./agenda-draft";
import { useDrawerFocus } from "./drawer-focus";

type Rooms = WorkingAgenda["rooms"];
type InspectorActions = {
  onCancel: () => void;
  onDiscard: () => void;
  onEdit: (change: Partial<DraftFields>) => void;
  onKeepDraft: (draft: AgendaDraft) => void;
  onRemove: () => void;
  onSave: () => void;
};

export function AgendaInspector({
  actions,
  busy,
  drawerLayout,
  item,
  onClose,
  pageHeading,
  rooms,
  status,
  takeFocus,
}: {
  actions: InspectorActions;
  busy: boolean;
  drawerLayout: boolean;
  item: WorkingItem;
  onClose: () => void;
  pageHeading: RefObject<HTMLElement | null>;
  rooms: Rooms;
  status: DraftStatus | undefined;
  takeFocus: boolean;
}) {
  const inspectorRef = useRef<HTMLElement>(null);
  useDrawerFocus({
    drawer: inspectorRef,
    fallback: () => calendarCard(item.id) ?? pageHeading.current,
    modal: drawerLayout,
    onClose,
    open: true,
    takeFocus,
  });
  const draft = status?.draft ?? startDraft(item);
  return (
    <aside
      className="agenda-inspector"
      ref={inspectorRef}
      {...(drawerLayout
        ? {
            "aria-label": `${item.kind} details`,
            "aria-modal": true,
            role: "dialog",
          }
        : {})}
    >
      <div className="agenda-inspector-heading">
        <div>
          <div className="eyebrow">{item.kind} details</div>
          <h2>
            {item.kind === "program"
              ? item.title
              : draft.fields.title.trim() || draft.label}
          </h2>
        </div>
        <button className="text-button" onClick={onClose} type="button">
          Close
        </button>
      </div>
      <InspectorForm
        actions={actions}
        busy={busy}
        draft={draft}
        item={item}
        rooms={rooms}
        status={status}
      />
      <PlacementActions
        busy={busy}
        item={item}
        onCancel={actions.onCancel}
        onRemove={actions.onRemove}
      />
    </aside>
  );
}

function calendarCard(itemId: string): HTMLElement | null | undefined {
  return document
    .querySelector(`[data-agenda-item="${CSS.escape(itemId)}"]`)
    ?.closest<HTMLElement>("[tabindex]");
}

function InspectorForm({
  actions,
  busy,
  draft,
  item,
  rooms,
  status,
}: {
  actions: InspectorActions;
  busy: boolean;
  draft: AgendaDraft;
  item: WorkingItem;
  rooms: Rooms;
  status: DraftStatus | undefined;
}) {
  const errors = status?.errors ?? {};
  const conflict = status?.conflict ?? false;
  const failure = conflict ? undefined : status?.failure;
  const cannotSave = conflict || hasErrors(errors);

  function submit(event: FormEvent) {
    event.preventDefault();
    if (!cannotSave) actions.onSave();
  }

  return (
    <form onSubmit={submit}>
      {item.kind === "service" && (
        <ServiceFields draft={draft} errors={errors} onEdit={actions.onEdit} />
      )}
      {draft.fields.scope === "room" && (
        <RoomField
          draft={draft}
          errors={errors}
          onEdit={actions.onEdit}
          rooms={rooms}
        />
      )}
      <TimeFields draft={draft} errors={errors} onEdit={actions.onEdit} />
      {item.conflicts.length > 0 && (
        <p className="form-error">{item.conflicts.join(" and ")} conflict</p>
      )}
      {item.roomArchivedAt && (
        <p className="form-error">
          This placement references an archived room.
        </p>
      )}
      {conflict && (
        <DraftConflict
          draft={draft}
          item={item}
          onDiscard={actions.onDiscard}
          onKeep={() => actions.onKeepDraft(draft)}
          rooms={rooms}
        />
      )}
      {failure && (
        <SaveFailure
          disabled={cannotSave}
          message={failure}
          onRetry={actions.onSave}
        />
      )}
      {!conflict && status?.problem && (
        <button
          className="text-button"
          onClick={actions.onDiscard}
          type="button"
        >
          Discard changes
        </button>
      )}
      <button
        className="secondary-button"
        disabled={cannotSave || Boolean(failure)}
        type="submit"
      >
        {busy ? "Saving…" : "Save changes"}
      </button>
    </form>
  );
}

function SaveFailure({
  disabled,
  message,
  onRetry,
}: {
  disabled: boolean;
  message: string;
  onRetry: () => void;
}) {
  return (
    <div className="agenda-save-error" role="alert">
      <p>{message}</p>
      <button
        className="text-button"
        disabled={disabled}
        onClick={onRetry}
        type="button"
      >
        Retry
      </button>
    </div>
  );
}

type FieldProps = {
  draft: AgendaDraft;
  errors: DraftErrors;
  onEdit: InspectorActions["onEdit"];
};

function ServiceFields({ draft, errors, onEdit }: FieldProps) {
  const errorId = useId();
  return (
    <>
      <label>
        Title
        <input
          aria-describedby={errors.title ? errorId : undefined}
          aria-invalid={Boolean(errors.title)}
          maxLength={160}
          onChange={(event) => onEdit({ title: event.target.value })}
          value={draft.fields.title}
        />
      </label>
      <DraftError id={errorId} message={errors.title} />
      <label>
        Scope
        <select
          onChange={(event) =>
            onEdit({ scope: event.target.value === "room" ? "room" : "event" })
          }
          value={draft.fields.scope}
        >
          <option value="event">All rooms</option>
          <option value="room">One room</option>
        </select>
      </label>
    </>
  );
}

function RoomField({
  draft,
  errors,
  onEdit,
  rooms,
}: FieldProps & { rooms: Rooms }) {
  const errorId = useId();
  return (
    <>
      <label>
        Room
        <select
          aria-describedby={errors.where ? errorId : undefined}
          aria-invalid={Boolean(errors.where)}
          onChange={(event) => onEdit({ roomId: event.target.value })}
          value={draft.fields.roomId}
        >
          <option value="">
            {draft.kind === "program" ? "Unassigned" : "Choose a room"}
          </option>
          {rooms.map((room) => (
            <option key={room.id} value={room.id}>
              {room.name}
              {room.archived ? " (archived)" : ""}
            </option>
          ))}
        </select>
      </label>
      <DraftError id={errorId} message={errors.where} />
    </>
  );
}

function TimeFields({ draft, errors, onEdit }: FieldProps) {
  const startsErrorId = useId();
  const endsErrorId = useId();
  // A problem with the range is said once, under the pair, and described by both fields.
  const shared = Boolean(errors.starts) && errors.starts === errors.ends;
  return (
    <>
      <TimeField
        errorId={shared ? endsErrorId : startsErrorId}
        invalid={Boolean(errors.starts)}
        label="Starts"
        onChange={(startsAtLocal) => onEdit({ startsAtLocal })}
        value={draft.fields.startsAtLocal}
      />
      <DraftError
        id={startsErrorId}
        message={shared ? undefined : errors.starts}
      />
      <TimeField
        errorId={endsErrorId}
        invalid={Boolean(errors.ends)}
        label="Ends"
        onChange={(endsAtLocal) => onEdit({ endsAtLocal })}
        value={draft.fields.endsAtLocal}
      />
      <DraftError id={endsErrorId} message={errors.ends} />
    </>
  );
}

function TimeField({
  errorId,
  invalid,
  label,
  onChange,
  value,
}: {
  errorId: string;
  invalid: boolean;
  label: string;
  onChange: (value: string) => void;
  value: string;
}) {
  return (
    <label>
      {label}
      <input
        aria-describedby={invalid ? errorId : undefined}
        aria-invalid={invalid}
        onChange={(event) => onChange(event.target.value)}
        step={900}
        type="datetime-local"
        value={value}
      />
    </label>
  );
}

function DraftError({
  id,
  message,
}: {
  id: string;
  message: string | undefined;
}) {
  return message ? (
    <p className="form-error" id={id} role="alert">
      {message}
    </p>
  ) : null;
}

const draftGroupLabels: Record<DraftGroup, string> = {
  title: "Title",
  where: "Room",
  when: "Time",
};

function DraftConflict({
  draft,
  item,
  onDiscard,
  onKeep,
  rooms,
}: {
  draft: AgendaDraft;
  item: WorkingItem;
  onDiscard: () => void;
  onKeep: () => void;
  rooms: Rooms;
}) {
  const saved = fieldsOfItem(item);
  const mine = unsavedGroups(draft);
  return (
    <div className="agenda-save-error" role="alert">
      <p>
        This item changed after you started editing. Nothing was overwritten.
      </p>
      <dl className="agenda-draft-conflict">
        {changedGroups(saved, draft.fields).map((group) => (
          <div key={group}>
            <dt>{draftGroupLabels[group]}</dt>
            <dd>Saved now: {describeGroup(group, saved, rooms)}</dd>
            <dd>
              {mine.includes(group)
                ? `Yours: ${describeGroup(group, draft.fields, rooms)}`
                : "You did not change this, so the saved value stays."}
            </dd>
          </div>
        ))}
      </dl>
      <button className="text-button" onClick={onKeep} type="button">
        Save my changes
      </button>
      <button className="text-button" onClick={onDiscard} type="button">
        Use the saved version
      </button>
    </div>
  );
}

function describeGroup(
  group: DraftGroup,
  fields: DraftFields,
  rooms: Rooms,
): string {
  if (group === "title") return fields.title;
  if (group === "when") {
    return `${fields.startsAtLocal.replace("T", " ")} to ${fields.endsAtLocal.replace("T", " ")}`;
  }
  if (fields.scope === "event") return "All rooms";
  return rooms.find((room) => room.id === fields.roomId)?.name ?? "Unassigned";
}

function PlacementActions({
  busy,
  item,
  onCancel,
  onRemove,
}: {
  busy: boolean;
  item: WorkingItem;
  onCancel: () => void;
  onRemove: () => void;
}) {
  if (item.kind === "service") {
    return (
      <div className="agenda-inspector-actions">
        <button
          className="text-button destructive-button"
          disabled={busy}
          onClick={onRemove}
          type="button"
        >
          Delete service block
        </button>
      </div>
    );
  }
  return (
    <div className="agenda-inspector-actions">
      <div>
        <p>
          {item.canceled
            ? "Restore this placement to the next published agenda."
            : "Cancellation keeps this placement and its calendar history."}
        </p>
        <button
          className={`text-button${item.canceled ? "" : " destructive-button"}`}
          disabled={busy}
          onClick={onCancel}
          type="button"
        >
          {item.canceled ? "Restore placement" : "Cancel placement"}
        </button>
      </div>
      <p>Return this program item to the unplaced palette.</p>
      <button
        className="text-button"
        disabled={busy}
        onClick={onRemove}
        type="button"
      >
        Return to unplaced
      </button>
    </div>
  );
}
