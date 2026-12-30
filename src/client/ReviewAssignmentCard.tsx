import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useState } from "react";

import type { SharedAnswer } from "../shared/cfps";
import type { StoredFile } from "../shared/files";
import { NO_SAVED_REVIEW } from "../shared/reviews";

import { Field } from "./Field";
import { SubmissionFileLinks } from "./SubmissionFileLinks";
import { trackBrowserEvent } from "./browser-telemetry";
import { useTRPC } from "./trpc";

export type ReviewRoundState = "draft" | "open" | "closed" | "published-lock";

type ReviewAssignment = {
  assignmentId: string;
  roundState: ReviewRoundState;
  author: boolean;
  submission: {
    id: string;
    revision: number;
    title: string;
    abstract: string;
    format: string;
    track: string;
    sharedAnswers: SharedAnswer[];
    fileAnswers: Array<
      Pick<StoredFile, "contentType" | "fileName" | "sizeBytes" | "url"> & {
        id: string;
        fieldKey: string;
      }
    >;
  };
  review: {
    score: number;
    comment: string | null;
    revision: number;
    stale: boolean;
    excluded: boolean;
  } | null;
};

const unavailableRoundMessages: Record<ReviewRoundState, string | undefined> = {
  open: undefined,
  draft:
    "Score and comment controls are unavailable until an organizer opens this review round.",
  closed:
    "Score and comment controls are unavailable because this review round is closed.",
  "published-lock":
    "Score and comment controls are permanently unavailable because outcomes from this review round are published.",
};

function whyUnavailable({ author, review, roundState }: ReviewAssignment) {
  if (!author) return unavailableRoundMessages[roundState];
  const refusal = "You are listed on this proposal, so you cannot score it.";
  return review?.excluded
    ? `${refusal} The score you saved earlier is not counted.`
    : refusal;
}

function savedReview({ review }: ReviewAssignment) {
  return review
    ? {
        score: review.score,
        comment: review.comment ?? "",
        revision: review.revision,
      }
    : { score: 3, comment: "", revision: NO_SAVED_REVIEW };
}

type SavedReview = ReturnType<typeof savedReview>;

function useSaveReview(
  slug: string,
  firstReview: boolean,
  onSaved: (saved: SavedReview) => void,
) {
  const trpc = useTRPC();
  const queryClient = useQueryClient();
  return useMutation(
    trpc.reviews.save.mutationOptions({
      onError: async () => {
        await queryClient.invalidateQueries(
          trpc.reviews.mine.queryFilter({ slug }),
        );
      },
      onSuccess: async (result, input) => {
        onSaved({
          score: input.score,
          comment: input.comment ?? "",
          revision: result.revision,
        });
        if (firstReview) trackBrowserEvent("review_completed");
        await queryClient.invalidateQueries(
          trpc.reviews.mine.queryFilter({ slug }),
        );
        await queryClient.invalidateQueries(
          trpc.reviews.organizerBoard.queryFilter({ slug }),
        );
      },
    }),
  );
}

function useReviewDraft(assignment: ReviewAssignment, slug: string) {
  const saved = savedReview(assignment);
  // The versions this draft was written against, which later refetches must not move.
  const [base, setBase] = useState(saved);
  const [readRevision, setReadRevision] = useState(
    assignment.submission.revision,
  );
  const [score, setScore] = useState(saved.score);
  const [comment, setComment] = useState(saved.comment);
  const draftIsUntouched =
    score === base.score && comment.trim() === base.comment;
  const savedElsewhere = saved.revision > base.revision;
  const proposalChanged = assignment.submission.revision > readRevision;
  if (savedElsewhere && draftIsUntouched) {
    adoptSaved();
  }
  function adoptSaved() {
    setBase(saved);
    setScore(saved.score);
    setComment(saved.comment);
  }
  const save = useSaveReview(slug, assignment.review === null, setBase);
  function edited() {
    if (!save.isPending) save.reset();
  }
  return {
    comment,
    draftIsUntouched,
    proposalChanged,
    save,
    saved,
    savedElsewhere,
    score,
    continueWithDraft: () => {
      save.reset();
      setBase(saved);
    },
    confirmProposalRead: () => {
      save.reset();
      setReadRevision(assignment.submission.revision);
    },
    editComment: (value: string) => {
      edited();
      setComment(value);
    },
    editScore: (value: number) => {
      edited();
      setScore(value);
    },
    submit: () =>
      save.mutate({
        assignmentId: assignment.assignmentId,
        score,
        comment: comment.trim() || null,
        expectedRevision: base.revision,
        expectedSubmissionRevision: readRevision,
      }),
    adoptSavedReview: () => {
      save.reset();
      adoptSaved();
    },
  };
}
type ReviewDraft = ReturnType<typeof useReviewDraft>;

export function ReviewAssignmentCard({
  assignment,
  slug,
}: {
  assignment: ReviewAssignment;
  slug: string;
}) {
  const draft = useReviewDraft(assignment, slug);
  const { submission } = assignment;
  const unavailableMessage = whyUnavailable(assignment);
  const unavailableMessageId = `review-unavailable-${assignment.assignmentId}`;

  return (
    <article className="review-proposal reviewer-card">
      <div className="review-proposal-copy">
        <div className="eyebrow">
          {submission.track} · {submission.format}
        </div>
        <h2>{submission.title}</h2>
        <p>{submission.abstract}</p>
        <SharedAnswers answers={submission.sharedAnswers} />
        <SubmissionFileLinks files={submission.fileAnswers} />
      </div>
      <form
        className="review-controls"
        onSubmit={(event) => {
          event.preventDefault();
          draft.submit();
        }}
      >
        {unavailableMessage ? (
          <p className="review-unavailable" id={unavailableMessageId}>
            {unavailableMessage}
          </p>
        ) : (
          <ReviewConflicts
            draft={draft}
            scoredEarlierVersion={assignment.review?.stale ?? false}
          />
        )}
        <ReviewFields
          assignmentId={assignment.assignmentId}
          describedBy={unavailableMessage ? unavailableMessageId : undefined}
          draft={draft}
        />
        <button
          className="primary-button"
          disabled={
            unavailableMessage !== undefined ||
            draft.save.isPending ||
            draft.proposalChanged ||
            draft.savedElsewhere
          }
          type="submit"
        >
          {submitLabel(draft.save.isPending, assignment.review !== null)}
        </button>
        <ReviewSaveStatus draft={draft} />
      </form>
    </article>
  );
}

function SharedAnswers({ answers }: { answers: SharedAnswer[] }) {
  if (answers.length === 0) return null;
  return (
    <dl className="shared-answers">
      {answers.map(({ key, label, answer }) => (
        <div key={key}>
          <dt>{label}</dt>
          <dd>{answer}</dd>
        </div>
      ))}
    </dl>
  );
}

function submitLabel(pending: boolean, hasReview: boolean) {
  if (pending) return "Saving…";
  return hasReview ? "Update review" : "Save review";
}

function ReviewConflicts({
  draft,
  scoredEarlierVersion,
}: {
  draft: ReviewDraft;
  scoredEarlierVersion: boolean;
}) {
  const { draftIsUntouched, proposalChanged, saved, savedElsewhere } = draft;
  return (
    <>
      {proposalChanged && (
        <div className="review-conflict" role="status">
          <p>
            This proposal changed after you opened it. Read the current version
            before you save. Your draft is still here.
          </p>
          <button
            className="mini-button"
            onClick={draft.confirmProposalRead}
            type="button"
          >
            I have read the current version
          </button>
        </div>
      )}
      {!proposalChanged && scoredEarlierVersion && (
        <p className="review-conflict">
          You scored an earlier version of this proposal, so that score is not
          counted. Save your review again to count it for this version.
        </p>
      )}
      {savedElsewhere && !draftIsUntouched && (
        <div className="review-conflict" role="status">
          <p>
            A newer review was saved in another tab or device. Choose which one
            to continue with.
          </p>
          <blockquote>
            <strong>Saved: score {saved.score}</strong>
            <p>{saved.comment || "No comment provided."}</p>
          </blockquote>
          <div className="review-conflict-actions">
            <button
              className="mini-button"
              onClick={draft.continueWithDraft}
              type="button"
            >
              Continue with my draft
            </button>
            <button
              className="text-button"
              onClick={draft.adoptSavedReview}
              type="button"
            >
              Use the saved review
            </button>
          </div>
        </div>
      )}
    </>
  );
}

function ReviewFields({
  assignmentId,
  describedBy,
  draft,
}: {
  assignmentId: string;
  describedBy: string | undefined;
  draft: ReviewDraft;
}) {
  return (
    <>
      <Field label="Score" name={`score-${assignmentId}`}>
        <select
          aria-describedby={describedBy}
          disabled={describedBy !== undefined}
          id={`score-${assignmentId}`}
          onChange={(event) => {
            draft.editScore(Number(event.target.value));
          }}
          value={draft.score}
        >
          {[1, 2, 3, 4, 5].map((value) => (
            <option key={value} value={value}>
              {value}
            </option>
          ))}
        </select>
      </Field>
      <Field label="Private reviewer comment" name={`comment-${assignmentId}`}>
        <textarea
          aria-describedby={describedBy}
          disabled={describedBy !== undefined}
          id={`comment-${assignmentId}`}
          maxLength={5000}
          onChange={(event) => {
            draft.editComment(event.target.value);
          }}
          value={draft.comment}
        />
      </Field>
    </>
  );
}

function ReviewSaveStatus({
  draft: { comment, save, score },
}: {
  draft: ReviewDraft;
}) {
  if (save.isError) {
    return (
      <p className="review-save-status review-save-error" role="alert">
        {save.error.data?.code === "CONFLICT"
          ? save.error.message
          : "Review could not be saved. Your score and comment are still here. Try again."}
      </p>
    );
  }
  const showsSavedReview =
    save.isSuccess &&
    save.variables.score === score &&
    (save.variables.comment ?? "") === comment.trim();
  if (!save.isPending && !showsSavedReview) return null;
  return (
    <p className="review-save-status" role="status">
      {save.isPending ? "Saving review…" : "Review saved"}
    </p>
  );
}
