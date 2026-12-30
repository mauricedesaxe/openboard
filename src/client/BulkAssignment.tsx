import { useState, type ReactNode } from "react";

import {
  MAX_REVIEWS_PER_PROPOSAL,
  type AssignmentPlan,
} from "../shared/assignment-plans";
import type { TrackId } from "../shared/cfps";
import type { UserId } from "../shared/events";
import type { SubmissionId } from "../shared/submissions";

import { Field } from "./Field";
import { ImpactDialog } from "./ImpactDialog";
import { pluralize } from "./pluralize";
import type { AssignmentPlanState } from "./use-assignment-plan";

type Reviewer = { id: string; name: string; email: string };
type BoardProposal = {
  id: string;
  title: string;
  track: string;
  trackId: string;
  status: "active" | "withdrawn";
  review: { assigned: number };
};
const DEFAULT_REVIEWS_PER_PROPOSAL = 2;

/** Surrounds the proposal list with everything that assigns many proposals at once. */
export function BulkAssignment({
  children,
  mode,
  plan,
  proposals,
  reviewers,
  roundIsClosed,
}: {
  children: ReactNode;
  mode: "assignments" | "overview" | "decisions";
  plan: AssignmentPlanState;
  proposals: BoardProposal[];
  reviewers: Reviewer[];
  roundIsClosed: boolean;
}) {
  if (mode !== "assignments" || roundIsClosed) return children;
  return (
    <>
      <AssignmentPlanDialog plan={plan} />
      {reviewers.length > 0 && proposals.length > 0 && (
        <AssignEvenly plan={plan} proposals={proposals} reviewers={reviewers} />
      )}
      {plan.previewError && (
        <p className="form-error" role="alert">
          {plan.previewError}
        </p>
      )}
      <UnassignedCount proposals={proposals} />
      {children}
      <TickedBar plan={plan} proposals={proposals} reviewers={reviewers} />
    </>
  );
}

function UnassignedCount({ proposals }: { proposals: BoardProposal[] }) {
  const active = proposals.filter(({ status }) => status === "active");
  if (active.length === 0) return null;
  const without = active.filter(({ review }) => review.assigned === 0).length;
  return (
    <p className="unassigned-count">
      {without === 0 ? (
        "Every active proposal has a reviewer."
      ) : (
        <>
          <strong>{without}</strong> active {pluralize(without, "proposal")}{" "}
          {without === 1 ? "has" : "have"} no reviewer.
        </>
      )}
    </p>
  );
}

function AssignEvenly({
  plan,
  proposals,
  reviewers,
}: {
  plan: AssignmentPlanState;
  proposals: BoardProposal[];
  reviewers: Reviewer[];
}) {
  const [picked, setPicked] = useState<ReadonlySet<string>>(new Set());
  const [reviewsPerProposal, setReviewsPerProposal] = useState(
    String(DEFAULT_REVIEWS_PER_PROPOSAL),
  );
  const [trackId, setTrackId] = useState("");
  const chosen = reviewers.filter(({ id }) => picked.has(id));
  return (
    <form
      aria-label="Assign evenly"
      className="assign-evenly"
      onSubmit={(event) => {
        event.preventDefault();
        // The options hold only track ids from the board.
        const chosenTrack = trackId as TrackId;
        plan.preview({
          kind: "even",
          reviewerUserIds: chosen.map(
            // The board lists people by their user id.
            ({ id }) => id as UserId,
          ),
          reviewsPerProposal: Number(reviewsPerProposal),
          trackId: trackId === "" ? null : chosenTrack,
        });
      }}
    >
      <div className="eyebrow">Assign evenly</div>
      <p>
        Fills each proposal up to the number of reviews you set and keeps
        reviewers’ loads even. Nobody gets their own proposal, and assignments
        you already made stay.
      </p>
      <ReviewerChoice
        onChange={setPicked}
        picked={picked}
        reviewers={reviewers}
      />
      <div className="assign-evenly-fields">
        <Field label="Reviews per proposal" name="reviews-per-proposal">
          <input
            id="reviews-per-proposal"
            max={MAX_REVIEWS_PER_PROPOSAL}
            min={1}
            onChange={(event) => setReviewsPerProposal(event.target.value)}
            required
            type="number"
            value={reviewsPerProposal}
          />
        </Field>
        <TrackChoice
          onChange={setTrackId}
          proposals={proposals}
          trackId={trackId}
        />
      </div>
      <button
        className="primary-button"
        disabled={plan.busy || chosen.length === 0}
        type="submit"
      >
        Preview plan
      </button>
      {chosen.length === 0 && (
        <p className="field-hint">Choose at least one reviewer to preview.</p>
      )}
    </form>
  );
}

function ReviewerChoice({
  onChange,
  picked,
  reviewers,
}: {
  onChange: (picked: ReadonlySet<string>) => void;
  picked: ReadonlySet<string>;
  reviewers: Reviewer[];
}) {
  return (
    <fieldset>
      <legend>Reviewers</legend>
      {reviewers.map((reviewer) => (
        <label key={reviewer.id}>
          <input
            checked={picked.has(reviewer.id)}
            onChange={(event) => {
              const next = new Set(picked);
              if (event.target.checked) next.add(reviewer.id);
              else next.delete(reviewer.id);
              onChange(next);
            }}
            type="checkbox"
          />
          {reviewer.name || reviewer.email}
        </label>
      ))}
    </fieldset>
  );
}

function TrackChoice({
  onChange,
  proposals,
  trackId,
}: {
  onChange: (trackId: string) => void;
  proposals: BoardProposal[];
  trackId: string;
}) {
  const tracks = new Map(
    proposals.map((proposal) => [proposal.trackId, proposal.track]),
  );
  return (
    <Field label="Track" name="assignment-track">
      <select
        id="assignment-track"
        onChange={(event) => onChange(event.target.value)}
        value={trackId}
      >
        <option value="">All tracks</option>
        {[...tracks].map(([id, name]) => (
          <option key={id} value={id}>
            {name}
          </option>
        ))}
      </select>
    </Field>
  );
}

export function TickProposal({
  plan,
  proposal,
}: {
  plan: AssignmentPlanState;
  proposal: BoardProposal;
}) {
  return (
    <label className="publication-selection">
      <input
        aria-label={`Tick ${proposal.title}`}
        checked={plan.ticked.has(proposal.id)}
        onChange={(event) => plan.tick(proposal.id, event.target.checked)}
        type="checkbox"
      />
      Tick to assign together
    </label>
  );
}

function TickedBar({
  plan,
  proposals,
  reviewers,
}: {
  plan: AssignmentPlanState;
  proposals: BoardProposal[];
  reviewers: Reviewer[];
}) {
  const [reviewerId, setReviewerId] = useState("");
  // A ticked proposal can leave the board or be withdrawn while the page is open.
  const ticked = proposals.filter(
    ({ id, status }) => status === "active" && plan.ticked.has(id),
  );
  const reviewer = reviewers.find(({ id }) => id === reviewerId);
  if (ticked.length === 0) return null;
  return (
    <section aria-label="Ticked proposals" className="publication-bar">
      <strong>
        {ticked.length} {pluralize(ticked.length, "proposal")} ticked
      </strong>
      <div className="ticked-actions">
        <select
          aria-label="Reviewer for ticked proposals"
          onChange={(event) => setReviewerId(event.target.value)}
          value={reviewer?.id ?? ""}
        >
          <option value="">Choose reviewer</option>
          {reviewers.map(({ id, name, email }) => (
            <option key={id} value={id}>
              {name || email}
            </option>
          ))}
        </select>
        <button
          className="primary-button"
          disabled={!reviewer || plan.busy}
          onClick={() => {
            if (!reviewer) return;
            plan.preview({
              kind: "ticked",
              // The board lists people by their user id.
              reviewerUserId: reviewer.id as UserId,
              submissionIds: ticked.map(
                // The board lists proposals by their submission id.
                ({ id }) => id as SubmissionId,
              ),
            });
          }}
          type="button"
        >
          Preview
        </button>
        <button className="text-button" onClick={plan.clearTicks} type="button">
          Clear ticks
        </button>
      </div>
    </section>
  );
}

function AssignmentPlanDialog({ plan }: { plan: AssignmentPlanState }) {
  const { shown } = plan;
  if (!shown) return null;
  const { assignments, reviewers } = shown.plan;
  const total = assignments.length;
  return (
    <ImpactDialog
      confirmLabel={
        total > 0 ? `Assign ${total} ${pluralize(total, "review")}` : undefined
      }
      onClose={plan.dismiss}
      onConfirm={plan.confirm}
      title={
        total > 0
          ? `Assign ${total} ${pluralize(total, "review")}?`
          : "Nothing to assign"
      }
    >
      <table className="plan-loads">
        <thead>
          <tr>
            <th scope="col">Reviewer</th>
            <th scope="col">Now</th>
            <th scope="col">Added</th>
            <th scope="col">After</th>
          </tr>
        </thead>
        <tbody>
          {reviewers.map(({ reviewerUserId, before, added }) => (
            <tr key={reviewerUserId}>
              <th scope="row">{shown.reviewers[reviewerUserId]}</th>
              <td>{before}</td>
              <td>+{added}</td>
              <td>{before + added}</td>
            </tr>
          ))}
        </tbody>
      </table>
      {shown.request.kind === "even" ? (
        <ShortProposals
          titles={shown.proposals}
          short={shown.plan.short}
          wanted={shown.request.reviewsPerProposal}
        />
      ) : (
        <SkippedProposals
          skipped={shown.plan.skipped}
          titles={shown.proposals}
        />
      )}
      {total > 0 && <p>Nothing is saved until you assign.</p>}
    </ImpactDialog>
  );
}

function ShortProposals({
  short,
  titles,
  wanted,
}: {
  short: AssignmentPlan["short"];
  titles: Record<string, string>;
  wanted: number;
}) {
  if (short.length === 0) {
    return (
      <p>
        Every proposal in this plan has {wanted} {pluralize(wanted, "reviewer")}{" "}
        or more.
      </p>
    );
  }
  const without = short.filter(({ reviewers }) => reviewers === 0);
  const fewer = short.filter(({ reviewers }) => reviewers > 0);
  return (
    <>
      <p>
        The reviewers you chose cannot fill every proposal, because they wrote
        it, already have it, or are too few.
      </p>
      {without.length > 0 && (
        <>
          <h3>Still no reviewer: {without.length}</h3>
          <ul className="plan-proposals">
            {without.map(({ submissionId }) => (
              <li key={submissionId}>{titles[submissionId]}</li>
            ))}
          </ul>
        </>
      )}
      {fewer.length > 0 && (
        <>
          <h3>
            Fewer than {wanted} reviewers: {fewer.length}
          </h3>
          <ul className="plan-proposals">
            {fewer.map(({ submissionId, reviewers }) => (
              <li key={submissionId}>
                {titles[submissionId]} · {reviewers} of {wanted}
              </li>
            ))}
          </ul>
        </>
      )}
    </>
  );
}

const skipReasons: Record<AssignmentPlan["skipped"][number]["reason"], string> =
  {
    author: "listed on this proposal",
    already_assigned: "already assigned",
    unavailable: "no longer active",
  };

function SkippedProposals({
  skipped,
  titles,
}: {
  skipped: AssignmentPlan["skipped"];
  titles: Record<string, string>;
}) {
  if (skipped.length === 0) return null;
  return (
    <>
      <h3>Left out: {skipped.length}</h3>
      <ul className="plan-proposals">
        {skipped.map(({ submissionId, reason }) => (
          <li key={submissionId}>
            {titles[submissionId]} · {skipReasons[reason]}
          </li>
        ))}
      </ul>
    </>
  );
}
