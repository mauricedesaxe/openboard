import { useQuery } from "@tanstack/react-query";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { useLocation, useParams } from "react-router";

import { FullPageStatus } from "./FullPageStatus";
import { ProposalForm, type ProposalWorkspaceProps } from "./ProposalForm";
import { useIdentity, useIdentityNavigate } from "./identity";
import { BoardStatus, SessionUnavailable } from "./page-status";
import {
  proposalArrivalSchema,
  type ProposalArrival,
} from "./proposal-arrival";
import { type DraftScope } from "./proposal-draft-store";
import type { OpenProposal } from "./proposal-form-state";
import { openAvailable, openProposal } from "./proposal-opening";
import { useTRPC } from "./trpc";

export function PublicCfpPage() {
  const { slug = "" } = useParams();
  const trpc = useTRPC();
  const { retry, unavailable, user: viewer } = useIdentity();
  const cfp = useQuery(
    trpc.cfps.publicByEventSlug.queryOptions(
      { slug },
      { refetchOnWindowFocus: false, retry: false, staleTime: Infinity },
    ),
  );

  if (unavailable) return <SessionUnavailable onRetry={retry} />;
  if (cfp.isPending || viewer === undefined)
    return <FullPageStatus label="Opening call for proposals" />;
  if (cfp.isError)
    return (
      <main className="public-cfp">
        <BoardStatus
          label={
            cfp.error.message === "This call for proposals is closed."
              ? "This CFP is closed"
              : "This CFP is not open"
          }
          detail={cfp.error.message}
        />
      </main>
    );

  return (
    <ProposalWorkspace
      cfp={cfp.data}
      key={`${cfp.data.cfpId}:${viewer?.id ?? "anonymous"}`}
      onAccountChanged={retry}
      slug={slug}
      viewer={viewer}
    />
  );
}

function ProposalWorkspace(props: ProposalWorkspaceProps) {
  const { cfp, slug, viewer } = props;
  const location = useLocation();
  const navigate = useIdentityNavigate();
  const [{ refusedUserId }] = useState(() =>
    proposalArrivalSchema.parse(location.state ?? {}),
  );
  const [scope] = useState<DraftScope>({ cfpId: cfp.cfpId, slug, viewer });
  const [open, setOpen] = useState<OpenProposal>();
  // Opening uses up the sign-in return, so a repeated effect must not open again.
  const started = useRef(false);

  async function show(opening: Promise<OpenProposal | undefined>) {
    const opened = await opening;
    if (opened) setOpen(opened);
  }

  const openOnArrival = useEffectEvent(() => {
    const arrival = proposalArrivalSchema.parse(location.state ?? {});
    void show(openProposal(scope, cfp, arrival));
    if (refusedUserId) replaceArrival({});
  });
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    openOnArrival();
  }, []);

  function replaceArrival(state: ProposalArrival) {
    navigate(
      { pathname: location.pathname, search: location.search },
      { replace: true, state },
    );
  }

  // The app restarts for the account it finds, so only the history entry can tell that account why.
  function handleAccountChange() {
    if (viewer) replaceArrival({ refusedUserId: viewer.id });
    props.onAccountChanged();
  }

  if (!open) return <FullPageStatus label="Opening call for proposals" />;
  return (
    <ProposalForm
      {...props}
      accountChanged={
        refusedUserId !== undefined && refusedUserId !== viewer?.id
      }
      key={open.draft.clientDraftId}
      onAccountChanged={handleAccountChange}
      onOpenAvailable={(choice) => show(openAvailable(scope, cfp, choice))}
      open={open}
      scope={scope}
    />
  );
}
