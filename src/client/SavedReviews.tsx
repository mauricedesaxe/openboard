import { pluralize } from "./pluralize";
import { assignmentNote } from "./review-versions";

type ProposalReviews = {
  assigned: number;
  completed: number;
  average: number | null;
  assignments: Array<{
    counted: boolean;
    id: string;
    reviewerName: string;
    reviewerEmail: string;
    score: number | null;
    comment: string | null;
    author: boolean;
    stale: boolean;
  }>;
  history: Array<{
    id: string;
    reviewerName: string;
    reviewerEmail: string;
    score: number;
    comment: string | null;
  }>;
};

export function ReviewMetrics({
  published,
  review: { assigned, assignments, average, completed },
  status,
}: {
  published: boolean;
  review: ProposalReviews;
  status: string;
}) {
  const uncounted = published
    ? 0
    : assignments.filter(({ counted, score }) => score !== null && !counted)
        .length;
  return (
    <div className="review-metrics">
      <span>
        {completed}/{assigned} reviewed
      </span>
      <span>Average {average?.toFixed(1) ?? "—"}</span>
      {uncounted > 0 && (
        <span>
          {uncounted} {pluralize(uncounted, "score")} not counted
        </span>
      )}
      <span>{status}</span>
    </div>
  );
}

export function SavedReviews({
  published,
  review: { assignments, history },
}: {
  published: boolean;
  review: ProposalReviews;
}) {
  const saved = assignments.filter(({ score }) => score !== null);
  return (
    <>
      {saved.length > 0 && (
        <div className="saved-reviews">
          <div className="eyebrow">Saved reviews</div>
          {saved.map((assignment) => (
            <SavedReview
              detail={`Score ${assignment.score}${assignmentNote(assignment, published)}`}
              key={assignment.id}
              review={assignment}
            />
          ))}
        </div>
      )}
      {history.length > 0 && (
        <details className="review-history">
          <summary>Review history, not counted ({history.length})</summary>
          {history.map((past) => (
            <SavedReview
              detail={`Score ${past.score} · assignment ended`}
              key={past.id}
              review={past}
            />
          ))}
        </details>
      )}
    </>
  );
}

function SavedReview({
  detail,
  review,
}: {
  detail: string;
  review: {
    reviewerName: string;
    reviewerEmail: string;
    comment: string | null;
  };
}) {
  return (
    <blockquote>
      <div>
        <strong>{review.reviewerName || review.reviewerEmail}</strong>
        <span>{detail}</span>
      </div>
      <p>{review.comment || "No comment provided."}</p>
    </blockquote>
  );
}
