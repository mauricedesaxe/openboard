import { Link } from "react-router";

import type { ProposalViewer } from "./proposal-draft-store";
import type { OpenedDraft } from "./proposal-drafts";

const hiddenDraftNotices: Record<OpenedDraft["hidden"][number], string> = {
  addressed:
    "This browser holds a draft that may be someone else’s, so it stays hidden. To open it, sign in with the address it was written for.",
  unaddressed:
    "A draft with no email address was started in this tab. Sign in to open it.",
  unmatchable:
    "This browser holds an older draft with no email address, so it cannot be opened.",
};

export function ProposalNotices({
  accountChanged,
  busy,
  onOpenAvailable,
  open,
  separated,
  slug,
  viewer,
}: {
  accountChanged: boolean;
  busy: boolean;
  onOpenAvailable: (choice: OpenedDraft["available"][number]) => void;
  open: Pick<OpenedDraft, "available" | "editedDuringSignIn" | "hidden">;
  separated: boolean;
  slug: string;
  viewer: ProposalViewer;
}) {
  return (
    <>
      {accountChanged && viewer && (
        <p className="invite-notice invite-notice-warning" role="status">
          You are now signed in as {viewer.email}. Nothing was submitted, and
          the earlier account’s draft is kept for that account.
        </p>
      )}
      {open.editedDuringSignIn && (
        <p className="invite-notice invite-notice-warning" role="status">
          You changed this proposal after asking for the code, so it was not
          submitted. Check it, then submit it.
        </p>
      )}
      {separated && (
        <p className="invite-notice invite-notice-warning" role="status">
          This draft was changed or submitted in another tab. Both versions are
          kept, and this one is now a separate proposal.
        </p>
      )}
      {open.available.map((choice) => (
        <div className="invite-notice" key={choice.draftId}>
          <span>{describeAvailableDraft(choice, viewer)}</span>
          <button
            className="text-button"
            disabled={busy}
            onClick={() => onOpenAvailable(choice)}
            type="button"
          >
            {!viewer ? "Continue it" : "Open it"}
          </button>
        </div>
      ))}
      {open.hidden.map((reason) => (
        <p className="invite-notice" key={reason} role="status">
          <span>{hiddenDraftNotices[reason]}</span>
          {!viewer && reason !== "unmatchable" && (
            <Link
              to={`/sign-in?returnTo=${encodeURIComponent(`/events/${slug}/cfp`)}`}
            >
              Sign in
            </Link>
          )}
        </p>
      ))}
    </>
  );
}

function describeAvailableDraft(
  choice: OpenedDraft["available"][number],
  viewer: ProposalViewer,
): string {
  if (choice.source === "own") {
    return `You have another draft for this call: ${choice.title?.trim() || "Untitled"}.`;
  }
  if (choice.source === "unaddressed") {
    return "A draft with no email address was started in this tab.";
  }
  return viewer
    ? "This browser holds a draft written with your address."
    : "A proposal was started in this tab.";
}
