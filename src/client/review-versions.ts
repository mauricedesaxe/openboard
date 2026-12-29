export function selectionVersion(submission: {
  revision: number;
  decision: { revision: number };
}) {
  return `${submission.decision.revision}:${submission.revision}`;
}

export function assignmentNote(
  assignment: { author: boolean; stale: boolean },
  published: boolean,
) {
  if (assignment.author) {
    return published
      ? " · listed on this proposal"
      : " · not counted, listed on this proposal";
  }
  return assignment.stale ? " · not counted, scored an earlier version" : "";
}
