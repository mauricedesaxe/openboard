import {
  agendaItemProblemMessages,
  invalidAgendaTimeRangeMessage,
  programPlacementDraftSchema,
  resolveAgendaTimes,
  serviceBlockDraftSchema,
  type AgendaEventWindow,
} from "../shared/agendas";

import type { WorkingAgenda, WorkingItem } from "./agenda-calendar-model";

export const removedItemMessage = "This item is no longer on the agenda.";

export type DraftFields = {
  title: string;
  scope: "event" | "room";
  roomId: string;
  startsAtLocal: string;
  endsAtLocal: string;
};

/** Unsaved edits to one item, with the version they started from. */
export type AgendaDraft = {
  itemId: string;
  kind: "program" | "service";
  label: string;
  base: { revision: number; fields: DraftFields };
  fields: DraftFields;
  /** What was sent since `base` and may be stored already, so typing the base value back is still an edit. */
  sent: DraftFields[];
};

/** Fields that only make sense together are merged and compared together. */
export type DraftGroup = "title" | "where" | "when";
export type DraftErrors = Partial<
  Record<"title" | "where" | "starts" | "ends", string>
>;

const draftGroups: DraftGroup[] = ["title", "where", "when"];
const groupFields: Record<DraftGroup, Array<keyof DraftFields>> = {
  title: ["title"],
  where: ["scope", "roomId"],
  when: ["startsAtLocal", "endsAtLocal"],
};

export function fieldsOfItem(item: WorkingItem): DraftFields {
  return {
    title: item.serviceTitle ?? "",
    scope: item.serviceScope ?? "room",
    roomId: item.roomId ?? "",
    startsAtLocal: item.startsAtLocal,
    endsAtLocal: item.endsAtLocal,
  };
}

export function itemLabel(
  item: Pick<WorkingItem, "kind" | "title" | "serviceTitle">,
): string {
  const title = item.kind === "program" ? item.title : item.serviceTitle;
  return title?.trim() || "Untitled service block";
}

export function startDraft(item: WorkingItem): AgendaDraft {
  const fields = fieldsOfItem(item);
  return {
    itemId: item.id,
    kind: item.kind,
    label: itemLabel(item),
    base: { revision: item.revision, fields },
    fields,
    sent: [],
  };
}

export function editDraft(
  draft: AgendaDraft,
  change: Partial<DraftFields>,
): AgendaDraft {
  return { ...draft, fields: { ...draft.fields, ...change } };
}

export function changedGroups(from: DraftFields, to: DraftFields) {
  return draftGroups.filter(
    (group) => groupValue(group, from) !== groupValue(group, to),
  );
}

/** The groups whose typed value may differ from what is stored. */
export function unsavedGroups(draft: AgendaDraft): DraftGroup[] {
  const possiblyStored = [draft.base.fields, ...draft.sent];
  return draftGroups.filter((group) =>
    possiblyStored.some((fields) =>
      changedGroups(fields, draft.fields).includes(group),
    ),
  );
}

export function isDirty(draft: AgendaDraft): boolean {
  return unsavedGroups(draft).length > 0;
}

/** Drops typed times that a later drag replaced, and keeps times typed after it. */
export function dropTypedTimes(
  draft: AgendaDraft,
  replaced: DraftFields,
): AgendaDraft {
  if (groupValue("when", draft.fields) !== groupValue("when", replaced)) {
    return draft;
  }
  const { startsAtLocal, endsAtLocal } = draft.base.fields;
  const times = { startsAtLocal, endsAtLocal };
  return {
    ...editDraft(draft, times),
    sent: draft.sent.map((fields) => ({ ...fields, ...times })),
  };
}

/** Moves a draft onto a newer version: edited groups keep the typed value, the rest take the saved one. */
export function rebaseDraft(
  draft: AgendaDraft,
  item: WorkingItem,
): AgendaDraft {
  const saved = fieldsOfItem(item);
  const edited = unsavedGroups(draft);
  const fields = { ...saved };
  for (const group of draftGroups) {
    // An equal group still keeps its typed form, so a trailing space survives a save.
    const keepsTyped =
      edited.includes(group) ||
      groupValue(group, saved) === groupValue(group, draft.fields);
    if (!keepsTyped) continue;
    for (const field of groupFields[group]) {
      Object.assign(fields, { [field]: draft.fields[field] });
    }
  }
  return {
    ...draft,
    label: itemLabel(item),
    base: { revision: item.revision, fields: saved },
    fields,
    sent: [],
  };
}

/** A newer version replaces the base silently only when it is our own or no unsaved edit differs from it. */
export function reconcileDraft(
  draft: AgendaDraft,
  item: WorkingItem,
  isOwnVersion = false,
): { conflict: boolean; draft: AgendaDraft } {
  if (item.revision === draft.base.revision) return { conflict: false, draft };
  const conflict =
    !isOwnVersion &&
    isDirty(draft) &&
    changedGroups(fieldsOfItem(item), draft.fields).length > 0;
  return { conflict, draft: conflict ? draft : rebaseDraft(draft, item) };
}

export function draftErrors(
  draft: AgendaDraft,
  event: AgendaEventWindow,
): DraftErrors {
  const parsed =
    draft.kind === "service"
      ? serviceBlockDraftSchema.safeParse(serviceInput(draft))
      : programPlacementDraftSchema.safeParse(programInput(draft));
  const errors: DraftErrors = {};
  for (const issue of parsed.error?.issues ?? []) {
    if (issue.path[0] === "title") {
      errors.title = agendaItemProblemMessages.missing_title;
    } else if (issue.path[0] === "scope" || issue.path[0] === "roomId") {
      errors.where = agendaItemProblemMessages.missing_room;
    } else if (issue.code === "custom") {
      errors.starts = errors.ends = invalidAgendaTimeRangeMessage;
    } else if (issue.path[0] === "startsAtLocal") {
      errors.starts = "Enter a start time.";
    } else {
      errors.ends = "Enter an end time.";
    }
  }
  if (!errors.starts && !errors.ends) {
    const times = resolveAgendaTimes(draft.fields, event);
    if (!times.ok) {
      const message = agendaItemProblemMessages[times.problem];
      if (times.affects.includes("start")) errors.starts = message;
      if (times.affects.includes("end")) errors.ends = message;
    }
  }
  return errors;
}

export function serviceInput(draft: AgendaDraft) {
  const { fields } = draft;
  return {
    title: fields.title.trim(),
    scope:
      fields.scope === "event"
        ? ({ type: "event" } as const)
        : ({ type: "room", roomId: fields.roomId } as const),
    startsAtLocal: fields.startsAtLocal,
    endsAtLocal: fields.endsAtLocal,
  };
}

export function programInput(draft: AgendaDraft) {
  return {
    roomId: draft.fields.roomId || null,
    startsAtLocal: draft.fields.startsAtLocal,
    endsAtLocal: draft.fields.endsAtLocal,
  };
}

function groupValue(group: DraftGroup, fields: DraftFields): string {
  if (group === "title") return fields.title.trim();
  if (group === "where") {
    return fields.scope === "event" ? "event" : `room:${fields.roomId}`;
  }
  return `${fields.startsAtLocal}/${fields.endsAtLocal}`;
}

export type DraftStatus = {
  draft: AgendaDraft;
  item: WorkingItem | undefined;
  /** The saved version changed under typed work, so the person has to choose. */
  conflict: boolean;
  errors: DraftErrors;
  failure: string | undefined;
  saving: boolean;
  /** Why this unsaved work cannot be saved now. */
  problem: string | undefined;
};

export function draftStatus(
  stored: AgendaDraft,
  agenda: WorkingAgenda,
  save: {
    failure: string | undefined;
    saving: boolean;
    isOwnVersion: (draft: AgendaDraft, item: WorkingItem) => boolean;
  },
): DraftStatus {
  const item = agenda.items.find(({ id }) => id === stored.itemId);
  // While our own save runs, the shown item already holds a version the draft has not followed yet.
  const { conflict, draft } =
    item && !save.saving
      ? reconcileDraft(stored, item, save.isOwnVersion(stored, item))
      : { conflict: false, draft: stored };
  const status = {
    draft,
    item,
    conflict,
    errors: draftErrors(draft, agenda),
    // A save whose answer was lost may still have been stored; then nothing is left to retry.
    failure: isDirty(draft) ? save.failure : undefined,
    saving: save.saving,
  };
  return { ...status, problem: draftProblem(status) };
}

function draftProblem(
  status: Omit<DraftStatus, "problem">,
): string | undefined {
  if (!isDirty(status.draft)) return undefined;
  if (!status.item && !status.saving) return removedItemMessage;
  if (status.conflict) {
    return "The saved version changed. Choose which details to keep.";
  }
  return Object.values(status.errors)[0] ?? status.failure;
}

export function hasErrors(errors: DraftErrors): boolean {
  return Object.keys(errors).length > 0;
}
