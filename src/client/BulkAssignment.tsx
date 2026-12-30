import { useState, type ReactNode } from "react";

import {
  MAX_REVIEWS_PER_PROPOSAL,
  type AssignmentPlan,
  type AssignmentRequest,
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
  if (mode !== "assignments") return children;
  const active = roundIsClosed
    ? []
    : proposals.filter(({ status }) => status === "active");
  const ticked = active.filter(({ id }) => plan.ticked.has(id));
  const canAssignEvenly = reviewers.length > 0 && active.length > 0;
  // The change that refused a plan can also take away the control that asked for it.
  const controlIsGone =
    plan.refusal?.kind === "even" ? !canAssignEvenly : ticked.length === 0;
  return (
    <>
      <AssignmentPlanDialog plan={plan} />
      {canAssignEvenly && (
        <AssignEvenly plan={plan} proposals={active} reviewers={reviewers} />
      )}
      <UnassignedCount proposals={active} />
      {children}
      {ticked.length > 0 && (
        <TickedBar plan={plan} reviewers={reviewers} ticked={ticked} />
      )}
      {plan.refusal && controlIsGone && (
        <section aria-label="Refused plan" className="publication-bar">
          <Refusal kind={plan.refusal.kind} plan={plan} />
          <button
            className="text-button"
            onClick={plan.clearRefusal}
            type="button"
          >
            Dismiss
          </button>
        </section>
      )}
    </>
  );
}

function Refusal({
  kind,
  plan,
}: {
  kind: AssignmentRequest["kind"];
  plan: AssignmentPlanState;
}) {
  if (plan.refusal?.kind !== kind) return null;
  return (
    <p className="form-error" role="alert">
      {plan.refusal.message}
    </p>
  );
}

function UnassignedCount({ proposals }: { proposals: BoardProposal[] }) {
  if (proposals.length === 0) return null;
  const without = proposals.filter(
    ({ review }) => review.assigned === 0,
  ).length;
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
  const tracks = new Map(
    proposals.map((proposal) => [proposal.trackId, proposal.track]),
  );
  // The chosen track can lose its last active proposal while the page is open.
  const track = tracks.has(trackId) ? trackId : "";
  const chosen = reviewers.filter(({ id }) => picked.has(id));
  return (
    <form
      aria-label="Assign evenly"
      className="assign-evenly"
      onSubmit={(event) => {
        event.preventDefault();
        // The options hold only track ids from the board.
        const chosenTrack = track as TrackId;
        plan.preview({
          kind: "even",
          reviewerUserIds: chosen.map(
            // The board lists people by their user id.
            ({ id }) => id as UserId,
          ),
          reviewsPerProposal: Number(reviewsPerProposal),
          trackId: track === "" ? null : chosenTrack,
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
        <TrackChoice onChange={setTrackId} trackId={track} tracks={tracks} />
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
      <Refusal kind="even" plan={plan} />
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
  trackId,
  tracks,
}: {
  onChange: (trackId: string) => void;
  trackId: string;
  tracks: ReadonlyMap<string, string>;
}) {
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
        aria-label={`Tick to assign together: ${proposal.title}`}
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
  reviewers,
  ticked,
}: {
  plan: AssignmentPlanState;
  reviewers: Reviewer[];
  ticked: BoardProposal[];
}) {
  const [reviewerId, setReviewerId] = useState("");
  const reviewer = reviewers.find(({ id }) => id === reviewerId);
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
      <Refusal kind="ticked" plan={plan} />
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
        No proposal in this plan has fewer than {wanted}{" "}
        {pluralize(wanted, "reviewer")}.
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
