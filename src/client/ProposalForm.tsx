import { useEffect, useRef, type FormEvent, type RefObject } from "react";
import { Link } from "react-router";

import { formatEventDateRange } from "../shared/date-time";
import type { SubmissionId } from "../shared/submissions";

import { FormChangedNotice } from "./FormChangedNotice";
import { ProposalNotices } from "./ProposalNotices";
import { IdeaStep, PeopleStep, QuestionsStep } from "./ProposalSteps";
import { SignInFailureNotice } from "./SignInFailureNotice";
import type { CodeRequest } from "./code-request";
import { formatDeadline } from "./event-format";
import type {
  DraftScope,
  KeptDraft,
  ProposalViewer,
} from "./proposal-draft-store";
import type { OpenedDraft } from "./proposal-drafts";
import { proposalStepProblem, useFocusProblem } from "./proposal-form";
import {
  useKeptProposal,
  type KeptProposal,
  type OpenProposal,
  type PublicCfp,
} from "./proposal-form-state";
import {
  publicCfpSteps,
  useProposalSignIn,
  useProposalSubmission,
} from "./proposal-submission";

export type ProposalWorkspaceProps = {
  cfp: PublicCfp;
  onAccountChanged: () => void;
  slug: string;
  viewer: ProposalViewer;
};

export function ProposalForm({
  accountChanged,
  cfp,
  onAccountChanged,
  onOpenAvailable,
  open,
  scope,
  viewer,
}: ProposalWorkspaceProps & {
  accountChanged: boolean;
  onOpenAvailable: (choice: OpenedDraft["available"][number]) => Promise<void>;
  open: OpenProposal;
  scope: DraftScope;
}) {
  const kept = useKeptProposal(open, scope, cfp);
  const submission = useProposalSubmission({
    cfp,
    kept,
    onAccountChanged,
    scope,
    submitOnOpen: open.submit,
  });
  const signIn = useProposalSignIn(cfp, kept, scope);
  const { step } = kept.draft;
  const steps = useProposalSteps(cfp, kept);
  const busy =
    submission.submitting || signIn.checkingFiles || signIn.request.sending;

  function advance(event: FormEvent) {
    event.preventDefault();
    if (step < publicCfpSteps.length - 1) return steps.goOn();
    void (viewer ? submission.submit() : signIn.requestCode());
  }

  return (
    <main className="public-cfp">
      <CfpHeader cfp={cfp} />
      <div className="public-form-shell">
        <CfpIntro name={cfp.name} step={step} />
        <section className="public-form-card">
          <ProposalNotices
            accountChanged={accountChanged}
            busy={busy}
            onOpenAvailable={(choice) => void onOpenAvailable(choice)}
            open={open}
            separated={kept.separated}
            slug={scope.slug}
            viewer={viewer}
          />
          <form onSubmit={advance}>
            <FormChangedNotice review={kept.draft.formReview} />
            <fieldset className="submission-fields" disabled={busy}>
              <StepFields
                busy={busy}
                cfp={cfp}
                heading={steps.heading}
                kept={kept}
                slug={scope.slug}
                viewer={viewer}
              />
              <FormActions
                blocked={busy || kept.files.checking}
                onBack={steps.goBack}
                request={viewer ? undefined : signIn.request}
                step={step}
                submitting={submission.submitting}
              />
              <SubmitProblems
                request={viewer ? undefined : signIn.request}
                signInError={signIn.error}
                submission={submission}
              />
            </fieldset>
          </form>
        </section>
      </div>
    </main>
  );
}

function useProposalSteps(cfp: PublicCfp, kept: KeptProposal) {
  const { step } = kept.draft;
  const heading = useRef<HTMLHeadingElement>(null);
  const shownStep = useRef(step);
  useEffect(() => {
    if (shownStep.current === step) return;
    shownStep.current = step;
    heading.current?.focus();
  }, [step]);
  // Runs after the heading focus, so a problem on the step just opened wins over its heading.
  useFocusProblem(kept.problem);

  function setStep(next: number) {
    kept.updateDraft((current) => ({ ...current, step: next }));
  }

  return {
    goBack: () => {
      kept.setProblem(undefined);
      setStep(step - 1);
    },
    goOn: () => {
      const problem = proposalStepProblem(step, cfp, kept.currentDraft());
      kept.setProblem(problem);
      if (!problem) setStep(step + 1);
    },
    heading,
  };
}

function StepFields({
  busy,
  cfp,
  heading,
  kept,
  slug,
  viewer,
}: {
  busy: boolean;
  cfp: PublicCfp;
  heading: RefObject<HTMLHeadingElement | null>;
  kept: KeptProposal;
  slug: string;
  viewer: ProposalViewer;
}) {
  const { draft, problem } = kept;
  function updateDraft(update: (current: KeptDraft) => KeptDraft) {
    kept.setProblem(undefined);
    kept.updateDraft(update);
  }
  const step = { cfp, heading, problem, updateDraft };
  const core = { ...step, coreAnswers: draft.coreAnswers };
  if (draft.step === 0) return <IdeaStep {...core} />;
  if (draft.step === 1) {
    return <PeopleStep {...core} submitter={draft.submitter} viewer={viewer} />;
  }
  return (
    <QuestionsStep
      {...step}
      busy={busy}
      draft={draft}
      files={kept.files}
      signInPath={
        viewer
          ? undefined
          : `/sign-in?returnTo=${encodeURIComponent(`/events/${slug}/cfp`)}`
      }
      viewer={viewer}
    />
  );
}

function CfpHeader({ cfp }: { cfp: PublicCfp }) {
  return (
    <header className="public-cfp-header">
      <Link className="wordmark" to="/">
        <span className="wordmark-mark">OB</span>
        <span>{cfp.event.name}</span>
      </Link>
      <div className="deadline">
        <span>Deadline</span>
        <strong>{formatDeadline(cfp.deadline, cfp.event.timezone)}</strong>
        <small>
          Event {formatEventDateRange(cfp.event.startsOn, cfp.event.endsOn)}
        </small>
      </div>
    </header>
  );
}

function CfpIntro({ name, step }: { name: string; step: number }) {
  return (
    <aside className="public-form-intro">
      <div className="eyebrow">Call for proposals</div>
      <h1>{name}</h1>
      <ol>
        {publicCfpSteps.map((label, index) => (
          <li className={step === index ? "current" : ""} key={label}>
            <span>0{index + 1}</span>
            {label}
          </li>
        ))}
      </ol>
    </aside>
  );
}

function FormActions({
  blocked,
  onBack,
  request,
  step,
  submitting,
}: {
  blocked: boolean;
  onBack: () => void;
  request: CodeRequest | undefined;
  step: number;
  submitting: boolean;
}) {
  let submitLabel = request ? "Sign in and submit" : "Submit proposal";
  if (submitting) submitLabel = "Submitting…";
  if (request?.sending) submitLabel = "Sending code…";
  return (
    <div className="public-form-actions">
      {step > 0 && (
        <button className="text-button" onClick={onBack} type="button">
          Back
        </button>
      )}
      {step < publicCfpSteps.length - 1 ? (
        <button className="primary-button" type="submit">
          Continue
        </button>
      ) : (
        <button
          className="primary-button"
          disabled={blocked || (request?.wait ?? 0) > 0}
          type="submit"
        >
          {submitLabel}
        </button>
      )}
    </div>
  );
}

function SubmitProblems({
  request,
  signInError,
  submission,
}: {
  request: CodeRequest | undefined;
  signInError: string | undefined;
  submission: ReturnType<typeof useProposalSubmission>;
}) {
  const shown = [submission.error, signInError].filter(
    (error) => error !== undefined,
  );
  return (
    <>
      {request?.failure && (
        <SignInFailureNotice
          action="Ask for a code again"
          failure={request.failure}
          secondsLeft={request.wait}
        />
      )}
      {shown.length > 0 && (
        <p className="form-error" role="alert">
          {shown.join(" ")}
        </p>
      )}
      {submission.recordedElsewhere && (
        <SubmittedElsewhere
          onSeparate={() => void submission.submitSeparately()}
          submissionId={submission.recordedElsewhere}
        />
      )}
    </>
  );
}

function SubmittedElsewhere({
  onSeparate,
  submissionId,
}: {
  onSeparate: () => void;
  submissionId: SubmissionId;
}) {
  return (
    <div
      className="invite-notice invite-notice-warning submission-conflict"
      role="alert"
    >
      <span>
        A different version of this proposal was already submitted. What you
        wrote here was not sent and is still saved.
      </span>
      <Link to={`/submissions/${submissionId}`}>
        Open the submitted proposal
      </Link>
      <button className="text-button" onClick={onSeparate} type="button">
        Submit this as a separate proposal
      </button>
    </div>
  );
}
