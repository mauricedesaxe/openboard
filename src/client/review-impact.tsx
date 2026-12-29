import type { EventRole } from "../shared/event-team";

import { ImpactDialog } from "./ImpactDialog";
import { pluralize } from "./pluralize";

export type QueueableStatus = "pending" | QueuedStatus;
type QueuedStatus = "accept_queued" | "decline_queued";
type DecisionStatus = QueueableStatus | "accepted" | "declined";
export type ReopenPreview = Array<{
  submissionId: string;
  title: string;
  status: DecisionStatus;
  revision: number;
}>;
export type RevokeAssignmentPreview = {
  assignmentId: string;
  reviewer: string;
  revision: number;
  score: number | null;
  counted: boolean;
  title: string;
};

function queuedOutcomeName(status: DecisionStatus) {
  return status === "accept_queued" ? "acceptance" : "decline";
}

export function OutcomeNote({
  cleared,
  onKeep,
  pending,
  selectionCleared,
  stale,
  status,
}: {
  cleared: QueuedStatus | null;
  onKeep: (status: QueuedStatus) => void;
  pending: boolean;
  selectionCleared: boolean;
  stale: boolean;
  status: DecisionStatus;
}) {
  if (status === "pending" && cleared) {
    return (
      <p className="outcome-note">
        Reopening the round removed the queued {queuedOutcomeName(cleared)}.
      </p>
    );
  }
  if (status !== "accept_queued" && status !== "decline_queued") return null;
  if (stale) {
    return (
      <div className="outcome-note" role="status">
        <p>
          This proposal changed after you queued the {queuedOutcomeName(status)}
          , so it cannot be published yet. Read the current version, then keep
          the outcome or choose another.
        </p>
        <button
          className="mini-button"
          disabled={pending}
          onClick={() => onKeep(status)}
          type="button"
        >
          Keep queued {queuedOutcomeName(status)}
        </button>
      </div>
    );
  }
  return selectionCleared ? (
    <p className="outcome-note" role="status">
      Selection cleared because the proposal or its outcome changed. Select it
      again to publish this version.
    </p>
  ) : null;
}

export function ReopenRoundDialog({
  onClose,
  onConfirm,
  outcomes,
}: {
  onClose: () => void;
  onConfirm: (
    explainedOutcomes: Array<{ submissionId: string; revision: number }>,
  ) => void;
  outcomes: ReopenPreview | undefined;
}) {
  if (!outcomes) return null;
  return (
    <ImpactDialog
      confirmLabel={
        outcomes.length === 0
          ? "Reopen round"
          : `Reopen and remove ${outcomes.length} ${pluralize(outcomes.length, "outcome")}`
      }
      onClose={onClose}
      onConfirm={() =>
        onConfirm(
          outcomes.map(({ submissionId, revision }) => ({
            submissionId,
            revision,
          })),
        )
      }
      title="Reopen this review round?"
    >
      {outcomes.length === 0 ? (
        <p>No outcomes are queued, so none are removed.</p>
      ) : (
        <>
          <p>
            Reopening removes {outcomes.length} queued{" "}
            {pluralize(outcomes.length, "outcome")}. You will need to queue{" "}
            {outcomes.length === 1 ? "it" : "them"} again.
          </p>
          <ul>
            {outcomes.map((outcome) => (
              <li key={outcome.submissionId}>
                {outcome.title} · queued {queuedOutcomeName(outcome.status)}
              </li>
            ))}
          </ul>
        </>
      )}
      <p>
        Saved scores and comments stay, and reviewers can edit them. No message
        is sent.
      </p>
    </ImpactDialog>
  );
}

function assignmentImpact({ counted, score }: RevokeAssignmentPreview) {
  if (score === null) {
    return "They have not saved a review, so no score is removed.";
  }
  const change = counted
    ? "stops counting toward the average"
    : "is already not counted, so the average stays the same";
  return `Their score of ${score} ${change}. The score and comment stay in the review history.`;
}

export function RevokeAssignmentDialog({
  assignment,
  onClose,
  onConfirm,
}: {
  assignment: RevokeAssignmentPreview | undefined;
  onClose: () => void;
  onConfirm: (revocation: {
    assignmentId: string;
    expectedRevision: number;
  }) => void;
}) {
  if (!assignment) return null;
  return (
    <ImpactDialog
      confirmLabel="Revoke assignment"
      onClose={onClose}
      onConfirm={() =>
        onConfirm({
          assignmentId: assignment.assignmentId,
          expectedRevision: assignment.revision,
        })
      }
      title={`Revoke ${assignment.reviewer}'s assignment?`}
    >
      <p>
        {assignment.reviewer} loses access to “{assignment.title}”.
      </p>
      <p>{assignmentImpact(assignment)}</p>
    </ImpactDialog>
  );
}

export type RevokeRolePreview = {
  id: string;
  email: string;
  role: EventRole;
  impact: { assignments: number; scores: number };
};

function reviewerRoleImpact({
  assignments,
  scores,
}: RevokeRolePreview["impact"]) {
  if (assignments === 0) {
    return "They have no assignments on unpublished proposals, so no score changes.";
  }
  const ended = `${assignments} ${pluralize(assignments, "assignment")} on unpublished proposals ${assignments === 1 ? "ends" : "end"}`;
  if (scores === 0) return `${ended}. No counted score is removed.`;
  return `${ended}, and ${scores} ${pluralize(scores, "score")} ${scores === 1 ? "stops" : "stop"} counting. The scores and comments stay in the review history.`;
}

export function RevokeRoleDialog({
  member,
  onClose,
  onConfirm,
}: {
  member: RevokeRolePreview | undefined;
  onClose: () => void;
  onConfirm: (revocation: {
    roleId: string;
    explainedImpact: RevokeRolePreview["impact"];
  }) => void;
}) {
  if (!member) return null;
  return (
    <ImpactDialog
      confirmLabel={`Revoke ${member.role} role`}
      onClose={onClose}
      onConfirm={() =>
        onConfirm({ roleId: member.id, explainedImpact: member.impact })
      }
      title={`Revoke the ${member.role} role?`}
    >
      <p>
        {member.email} loses {member.role} access to this event.
      </p>
      {member.role === "reviewer" && <p>{reviewerRoleImpact(member.impact)}</p>}
    </ImpactDialog>
  );
}
