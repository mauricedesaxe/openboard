import type { RevokeAssignmentPreview } from "./review-impact";
import { assignmentNote } from "./review-versions";

type Assignment = Pick<
  RevokeAssignmentPreview,
  "counted" | "revision" | "score"
> & {
  id: string;
  reviewerName: string;
  reviewerEmail: string;
  stale: boolean;
  author: boolean;
};

export function AssignmentList({
  assignments,
  isRevoking,
  locked,
  onRevoke,
  published,
  title,
}: {
  assignments: Assignment[];
  isRevoking: (assignmentId: string) => boolean;
  locked: boolean;
  onRevoke: (assignment: RevokeAssignmentPreview) => void;
  published: boolean;
  title: string;
}) {
  return (
    <div className="assignment-list">
      {assignments.map((assignment) => {
        const reviewer = assignment.reviewerName || assignment.reviewerEmail;
        return (
          <div className="assignment-row" key={assignment.id}>
            <span>
              {reviewer} · {assignment.score ?? "not scored"}
              {assignmentNote(assignment, published)}
            </span>
            {!locked && (
              <button
                className="text-button"
                disabled={isRevoking(assignment.id)}
                onClick={() =>
                  onRevoke({
                    assignmentId: assignment.id,
                    reviewer,
                    revision: assignment.revision,
                    score: assignment.score,
                    counted: assignment.counted,
                    title,
                  })
                }
                type="button"
              >
                {isRevoking(assignment.id) ? "Revoking…" : "Revoke"}
              </button>
            )}
          </div>
        );
      })}
    </div>
  );
}

export function ReviewerOptions({
  authorIds,
  reviewers,
}: {
  authorIds: string[];
  reviewers: Array<{ id: string; name: string; email: string }>;
}) {
  return reviewers.map(({ id, name, email }) => {
    const author = authorIds.includes(id);
    return (
      <option disabled={author} key={id} value={id}>
        {name ? `${name} · ${email}` : email}
        {author ? " · listed on this proposal" : ""}
      </option>
    );
  });
}

export function PublicationSelection({
  checked,
  onChange,
}: {
  checked: boolean;
  onChange: (selected: boolean) => void;
}) {
  return (
    <label className="publication-selection">
      <input
        checked={checked}
        onChange={(event) => onChange(event.target.checked)}
        type="checkbox"
      />
      Include in this publication
    </label>
  );
}
