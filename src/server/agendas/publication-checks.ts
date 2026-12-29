import type {
  AgendaItemProblem,
  AgendaTimesResolution,
} from "../../shared/agendas";

/** What decides whether one agenda item can be published. */
type CheckedItem = {
  canceled: boolean;
  conflicts: Array<"room" | "speaker">;
  decisionStatus: string | null;
  kind: "program" | "service";
  problems: AgendaItemProblem[];
  programItemId: string | null;
  roomArchivedAt: Date | null;
  roomId: string | null;
  roomName: string | null;
  serviceTitle: string | null;
  submissionStatus: string | null;
  title: string | null;
  trackArchivedAt: Date | null;
  trackName: string | null;
};

export function publicationProblems(
  item: CheckedItem,
  times: AgendaTimesResolution | undefined,
): AgendaItemProblem[] {
  const problems: AgendaItemProblem[] = [];
  if (item.kind === "service" && !item.serviceTitle?.trim()) {
    problems.push("missing_title");
  }
  if (!item.canceled) {
    if (item.kind === "program") {
      if (
        !item.programItemId ||
        item.submissionStatus !== "active" ||
        item.decisionStatus !== "accepted"
      ) {
        problems.push("program_item_unavailable");
      } else if (!item.trackName || item.trackArchivedAt) {
        problems.push("archived_track");
      }
      if (!item.roomId) problems.push("missing_room");
    }
    if (item.roomId && (!item.roomName || item.roomArchivedAt)) {
      problems.push("archived_room");
    }
  }
  // A canceled placement still needs a usable time, because its calendar cancellation carries it.
  if (times && !times.ok) problems.push(times.problem);
  return problems;
}

export function validateForPublication(items: CheckedItem[]):
  | { ok: true }
  | {
      ok: false;
      error: AgendaItemProblem | "room_conflict" | "speaker_conflict";
      itemTitle?: string;
    } {
  for (const item of items) {
    const [problem] = item.problems;
    if (!problem) continue;
    const itemTitle =
      (item.kind === "program" ? item.title : item.serviceTitle?.trim()) ||
      "Untitled service block";
    return { ok: false, error: problem, itemTitle };
  }
  for (const conflict of ["room", "speaker"] as const) {
    if (
      items.some((item) => !item.canceled && item.conflicts.includes(conflict))
    ) {
      return { ok: false, error: `${conflict}_conflict` };
    }
  }
  return { ok: true };
}
