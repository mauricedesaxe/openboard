import type { RefObject } from "react";

import { visibleCustomFields } from "../shared/cfps";

import { Field } from "./Field";
import { fieldErrorProps } from "./field-error";
import { ABSTRACT_HINT, PublicCustomField } from "./form-fields";
import type { KeptDraft, ProposalViewer } from "./proposal-draft-store";
import { problemMessage, type FieldProblem } from "./proposal-form";
import type {
  KeptProposal,
  PublicCfp,
  UpdateDraft,
} from "./proposal-form-state";

type StepProps = {
  cfp: PublicCfp;
  heading: RefObject<HTMLHeadingElement | null>;
  problem: FieldProblem | undefined;
  updateDraft: UpdateDraft;
};
type CoreStepProps = StepProps & { coreAnswers: KeptDraft["coreAnswers"] };

function answerSetter(updateDraft: UpdateDraft) {
  return (answer: Partial<KeptDraft["coreAnswers"]>) =>
    updateDraft((current) => ({
      ...current,
      coreAnswers: { ...current.coreAnswers, ...answer },
    }));
}

export function IdeaStep({
  cfp,
  coreAnswers,
  heading,
  problem,
  updateDraft,
}: CoreStepProps) {
  const setAnswer = answerSetter(updateDraft);
  return (
    <>
      <div className="eyebrow">01 · The idea</div>
      <h2 ref={heading} tabIndex={-1}>
        What do you want to share?
      </h2>
      <Field
        label="Title"
        name="public-title"
        error={problemMessage(problem, "public-title")}
        required={cfp.coreFields.title.required}
      >
        <input
          id="public-title"
          {...fieldErrorProps(
            "public-title",
            problemMessage(problem, "public-title"),
          )}
          required={cfp.coreFields.title.required}
          value={coreAnswers.title}
          onChange={(event) => setAnswer({ title: event.target.value })}
        />
      </Field>
      <Field
        hint={ABSTRACT_HINT}
        label="Abstract"
        name="public-abstract"
        error={problemMessage(problem, "public-abstract")}
        required={cfp.coreFields.abstract.required}
      >
        <textarea
          id="public-abstract"
          {...fieldErrorProps(
            "public-abstract",
            problemMessage(problem, "public-abstract"),
          )}
          required={cfp.coreFields.abstract.required}
          value={coreAnswers.abstract}
          onChange={(event) => setAnswer({ abstract: event.target.value })}
        />
      </Field>
      <PlacementFields
        cfp={cfp}
        updateDraft={updateDraft}
        coreAnswers={coreAnswers}
        problem={problem}
      />
    </>
  );
}

function PlacementFields({
  cfp,
  coreAnswers,
  problem,
  updateDraft,
}: Omit<CoreStepProps, "heading">) {
  const setAnswer = answerSetter(updateDraft);
  return (
    <div className="field-pair">
      <Field
        label="Format"
        name="public-format"
        error={problemMessage(problem, "public-format")}
        required={cfp.coreFields.format.required}
      >
        <select
          id="public-format"
          {...fieldErrorProps(
            "public-format",
            problemMessage(problem, "public-format"),
          )}
          required={cfp.coreFields.format.required}
          value={coreAnswers.format}
          onChange={(event) => setAnswer({ format: event.target.value })}
        >
          <option value="">Choose a format</option>
          {cfp.formats.map((format) => (
            <option key={format}>{format}</option>
          ))}
        </select>
      </Field>
      <Field
        label="Track"
        name="public-track"
        error={problemMessage(problem, "public-track")}
        required={cfp.coreFields.track.required}
      >
        <select
          id="public-track"
          {...fieldErrorProps(
            "public-track",
            problemMessage(problem, "public-track"),
          )}
          required={cfp.coreFields.track.required}
          value={coreAnswers.track}
          onChange={(event) => setAnswer({ track: event.target.value })}
        >
          <option value="">Choose a track</option>
          {cfp.tracks.map((track) => (
            <option key={track.id} value={track.id}>
              {track.name}
            </option>
          ))}
        </select>
      </Field>
    </div>
  );
}

export function PeopleStep({
  cfp,
  coreAnswers,
  heading,
  problem,
  submitter,
  updateDraft,
  viewer,
}: CoreStepProps & {
  submitter: KeptDraft["submitter"];
  viewer: ProposalViewer;
}) {
  const setAnswer = answerSetter(updateDraft);
  return (
    <>
      <div className="eyebrow">02 · The people</div>
      <h2 ref={heading} tabIndex={-1}>
        Who will present?
      </h2>
      <Field
        label="Proposed speaker name"
        name="speaker-name"
        error={problemMessage(problem, "speaker-name")}
        required={cfp.coreFields.proposedSpeakers.required}
      >
        <input
          id="speaker-name"
          {...fieldErrorProps(
            "speaker-name",
            problemMessage(problem, "speaker-name"),
          )}
          required={cfp.coreFields.proposedSpeakers.required}
          value={coreAnswers.speakerName}
          onChange={(event) => setAnswer({ speakerName: event.target.value })}
        />
      </Field>
      <Field
        label="Proposed speaker email"
        name="speaker-email"
        error={problemMessage(problem, "speaker-email")}
        required={cfp.coreFields.proposedSpeakers.required}
      >
        <input
          id="speaker-email"
          {...fieldErrorProps(
            "speaker-email",
            problemMessage(problem, "speaker-email"),
          )}
          required={cfp.coreFields.proposedSpeakers.required}
          type="email"
          value={coreAnswers.speakerEmail}
          onChange={(event) => setAnswer({ speakerEmail: event.target.value })}
        />
      </Field>
      {!viewer && (
        <SubmitterChoice
          onChange={(next) =>
            updateDraft((current) => ({ ...current, submitter: next }))
          }
          speakerEmail={coreAnswers.speakerEmail}
          submitter={submitter}
        />
      )}
    </>
  );
}

export function QuestionsStep({
  busy,
  cfp,
  draft,
  files,
  heading,
  problem,
  signInPath,
  updateDraft,
  viewer,
}: StepProps & {
  busy: boolean;
  draft: KeptDraft;
  files: KeptProposal["files"];
  signInPath: string | undefined;
  viewer: ProposalViewer;
}) {
  return (
    <>
      <div className="eyebrow">03 · Event questions</div>
      <h2 ref={heading} tabIndex={-1}>
        A few details for this event.
      </h2>
      {visibleCustomFields(cfp.customFields, draft.customAnswers).map(
        (field) => (
          <PublicCustomField
            disabled={busy}
            error={problemMessage(problem, field.key)}
            field={field}
            file={{
              actions: files,
              activity: files.activity[field.key],
              choice: draft.fileChoices?.[field.key],
              keepsAnswers: true,
              signInPath,
            }}
            key={field.key}
            value={draft.customAnswers[field.key] ?? ""}
            onChange={(value) =>
              updateDraft((current) => ({
                ...current,
                customAnswers: { ...current.customAnswers, [field.key]: value },
              }))
            }
          />
        ),
      )}
      {cfp.customFields.length === 0 && (
        <p className="muted">
          No extra questions. Your proposal is ready for the submission step.
        </p>
      )}
      {viewer && (
        <p className="submitter-account">
          You are submitting as <strong>{viewer.email}</strong>.
        </p>
      )}
    </>
  );
}

function SubmitterChoice({
  onChange,
  speakerEmail,
  submitter,
}: {
  onChange: (submitter: KeptDraft["submitter"]) => void;
  speakerEmail: string;
  submitter: KeptDraft["submitter"];
}) {
  return (
    <fieldset className="submitter-choice">
      <legend>Who is submitting?</legend>
      <label>
        <input
          checked={submitter.role === "speaker"}
          name="submitter-role"
          onChange={() => onChange({ ...submitter, role: "speaker" })}
          required
          type="radio"
        />
        <span>
          I’m the proposed speaker
          <small>
            We send the sign-in code to {speakerEmail || "the speaker’s email"}.
          </small>
        </span>
      </label>
      <label>
        <input
          checked={submitter.role === "someone-else"}
          name="submitter-role"
          onChange={() => onChange({ ...submitter, role: "someone-else" })}
          required
          type="radio"
        />
        <span>
          I’m submitting for someone else
          <small>
            We send the code to you. The speaker is invited once you submit.
          </small>
        </span>
      </label>
      {submitter.role === "someone-else" && (
        <Field
          hint="This address will own the proposal."
          label="Your email"
          name="submitter-email"
          required
        >
          <input
            autoComplete="email"
            id="submitter-email"
            onChange={(event) =>
              onChange({ ...submitter, email: event.target.value })
            }
            required
            type="email"
            value={submitter.email}
          />
        </Field>
      )}
    </fieldset>
  );
}
