import type { ProposalFormReview } from "../shared/submissions";

export function FormChangedNotice({
  review,
}: {
  review: ProposalFormReview | undefined;
}) {
  if (!review) return null;
  return (
    <div className="form-changed" ref={scrollToNotice} role="alert">
      <strong>
        This form changed after you started. Your proposal has not been sent.
      </strong>{" "}
      Check each step, then submit.
      <ul>
        {review.cleared.map(({ label, answer }, index) => (
          <li key={`cleared-${index}`}>
            Choose again: {label}
            {answer && ` (“${answer}” is no longer offered)`}
          </li>
        ))}
        {review.added.map((label, index) => (
          <li key={`added-${index}`}>New question: {label}</li>
        ))}
        {review.reworded.map(({ from, to }, index) => (
          <li key={`reworded-${index}`}>
            “{from}” is now “{to}”. Check that your answer still fits.
          </li>
        ))}
        {review.removed.map(({ label, answer }, index) => (
          <li key={`removed-${index}`}>
            No longer asked: {label}
            {answer && ` (you answered “${answer}”)`}
          </li>
        ))}
      </ul>
    </div>
  );
}

function scrollToNotice(notice: HTMLElement | null) {
  notice?.scrollIntoView({ block: "center" });
}
