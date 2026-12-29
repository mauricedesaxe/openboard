/** What two agenda items need to be compared for a room or speaker conflict. */
type ScheduledItem = {
  canceled: boolean;
  conflicts: Array<"room" | "speaker">;
  endsAtLocal: string;
  roomId: string | null;
  serviceScope: "room" | "event" | null;
  speakers: Array<{ claimedUserId: string | null }>;
  startsAtLocal: string;
};

export function deriveConflicts(items: ScheduledItem[]): void {
  const active = items.filter((item) => !item.canceled);
  for (let leftIndex = 0; leftIndex < active.length; leftIndex += 1) {
    for (
      let rightIndex = leftIndex + 1;
      rightIndex < active.length;
      rightIndex += 1
    ) {
      const left = active[leftIndex];
      const right = active[rightIndex];
      if (!left || !right || !overlaps(left, right)) continue;
      if (roomsOverlap(left, right)) addConflict(left, right, "room");
      const leftUsers = new Set(
        left.speakers.flatMap((speaker) =>
          speaker.claimedUserId ? [speaker.claimedUserId] : [],
        ),
      );
      if (
        right.speakers.some(
          (speaker) =>
            speaker.claimedUserId && leftUsers.has(speaker.claimedUserId),
        )
      ) {
        addConflict(left, right, "speaker");
      }
    }
  }
}

function overlaps(left: ScheduledItem, right: ScheduledItem): boolean {
  return (
    left.startsAtLocal < right.endsAtLocal &&
    right.startsAtLocal < left.endsAtLocal
  );
}

function roomsOverlap(left: ScheduledItem, right: ScheduledItem): boolean {
  if (left.serviceScope === "event" || right.serviceScope === "event")
    return true;
  return Boolean(left.roomId && left.roomId === right.roomId);
}

function addConflict(
  left: ScheduledItem,
  right: ScheduledItem,
  conflict: "room" | "speaker",
): void {
  if (!left.conflicts.includes(conflict)) left.conflicts.push(conflict);
  if (!right.conflicts.includes(conflict)) right.conflicts.push(conflict);
}
