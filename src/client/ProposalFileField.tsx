import { useRef, type RefObject } from "react";
import { Link } from "react-router";

import { isImpossibleFileField, type FileField } from "../shared/cfps";
import { usableFileTypes } from "../shared/files";
import type { FileChoice } from "../shared/submissions";

import { Field } from "./Field";
import { fieldErrorProps } from "./field-error";
import {
  confirmedFile,
  fileRuleLabel,
  unresolvedFileMessage,
} from "./file-choices";
import type { FileActivity } from "./use-proposal-files";

export type ProposalFileActions = {
  select: (field: FileField, file: File) => Promise<void>;
  keepPrevious: (fieldKey: string) => void;
  remove: (fieldKey: string) => Promise<void>;
  retrySave: (fieldKey: string) => Promise<void>;
};

export function ProposalFileField({
  actions,
  activity,
  choice,
  disabled,
  error,
  field,
  keepsAnswers = false,
  signInPath,
  url,
}: {
  actions: ProposalFileActions;
  activity: FileActivity | undefined;
  choice: FileChoice | undefined;
  disabled: boolean;
  error: string | undefined;
  field: FileField;
  /** Set where unsent answers stay in this browser. */
  keepsAnswers?: boolean;
  /** Set while signed out, when leaving the form would lose an unsaved file. */
  signInPath?: string | undefined;
  url?: string | undefined;
}) {
  const input = useRef<HTMLInputElement>(null);
  const impossible = isImpossibleFileField(field);

  function settle(action: () => void) {
    action();
    // The pressed button disappears, which would drop keyboard focus.
    document.getElementById(field.key)?.focus();
  }

  const remove = () => settle(() => void actions.remove(field.key));

  return (
    <Field
      error={error}
      {...(impossible ? {} : { hint: fileRuleLabel(field) })}
      label={field.label}
      name={field.key}
      required={field.required}
    >
      {impossible && (
        <ImpossibleQuestion field={field} keepsAnswers={keepsAnswers} />
      )}
      {!impossible && (
        <FileInput
          disabled={disabled}
          error={error}
          field={field}
          onPick={(file) => void actions.select(field, file)}
          ref={input}
        />
      )}
      {choice?.status === "confirmed" && (
        <AttachedFile
          fileName={choice.fileName}
          onRemove={disabled ? undefined : remove}
          url={url}
        />
      )}
      {choice?.status === "unresolved" && !(impossible && field.required) && (
        <UnresolvedFile
          choice={choice}
          disabled={disabled}
          field={field}
          onChooseAnother={
            impossible ? undefined : () => input.current?.click()
          }
          onKeep={() => settle(() => actions.keepPrevious(field.key))}
          onRemove={remove}
        />
      )}
      <FileActivityNotice
        activity={activity}
        fileName={confirmedFile(choice)?.fileName}
        onRetryRemove={() => void actions.remove(field.key)}
        onRetrySave={() => void actions.retrySave(field.key)}
        signInPath={signInPath}
      />
    </Field>
  );
}

function FileInput({
  disabled,
  error,
  field,
  onPick,
  ref,
}: {
  disabled: boolean;
  error: string | undefined;
  field: FileField;
  onPick: (file: File) => void;
  ref: RefObject<HTMLInputElement | null>;
}) {
  return (
    <input
      aria-required={field.required}
      accept={usableFileTypes(field.acceptedTypes).join(",")}
      className="file-input"
      disabled={disabled}
      id={field.key}
      ref={ref}
      type="file"
      {...fieldErrorProps(field.key, error)}
      onChange={({ currentTarget }) => {
        const file = currentTarget.files?.[0];
        if (file) onPick(file);
        // Lets the same file be picked again after a rejection.
        currentTarget.value = "";
      }}
    />
  );
}

function FileActivityNotice({
  activity,
  fileName,
  onRetryRemove,
  onRetrySave,
  signInPath,
}: {
  activity: FileActivity | undefined;
  fileName: string | undefined;
  onRetryRemove: () => void;
  onRetrySave: () => void;
  signInPath: string | undefined;
}) {
  if (activity === "checking")
    return (
      <p className="file-choice" role="status">
        Checking the file…
      </p>
    );
  if (activity === "remove-failed")
    return <UndeletedFile onRetry={onRetryRemove} />;
  if (activity !== "save-failed" || !fileName) return null;
  return (
    <UnsavedFile
      fileName={fileName}
      onRetry={onRetrySave}
      signInPath={signInPath}
    />
  );
}

function UnresolvedFile({
  choice,
  disabled,
  field,
  onChooseAnother,
  onKeep,
  onRemove,
}: {
  choice: Extract<FileChoice, { status: "unresolved" }>;
  disabled: boolean;
  field: FileField;
  onChooseAnother: (() => void) | undefined;
  onKeep: () => void;
  onRemove: () => void;
}) {
  const previous = confirmedFile(choice);
  return (
    <div className="file-choice file-choice-attention" role="alert">
      <p>{unresolvedFileMessage(field, choice)}</p>
      <div className="file-choice-actions">
        {onChooseAnother && (
          <button
            className="text-button"
            disabled={disabled}
            onClick={onChooseAnother}
            type="button"
          >
            Choose another file
          </button>
        )}
        {previous && (
          <button
            className="text-button"
            disabled={disabled}
            onClick={onKeep}
            type="button"
          >
            Keep “{previous.fileName}”
          </button>
        )}
        {!field.required && (
          <button
            className="text-button"
            disabled={disabled}
            onClick={onRemove}
            type="button"
          >
            Continue without a file
          </button>
        )}
      </div>
    </div>
  );
}

function ImpossibleQuestion({
  field,
  keepsAnswers,
}: {
  field: FileField;
  keepsAnswers: boolean;
}) {
  const required = keepsAnswers
    ? "You cannot submit until the organizer corrects it. Your answers stay saved in this browser."
    : "Your changes cannot be saved until the organizer corrects it.";
  return (
    <p
      className="file-choice file-choice-attention"
      id={field.key}
      tabIndex={-1}
    >
      This question asks for a file type OpenBoard cannot accept.{" "}
      {field.required ? required : "You can leave it unanswered."}
    </p>
  );
}

function AttachedFile({
  fileName,
  onRemove,
  url,
}: {
  fileName: string;
  onRemove: (() => void) | undefined;
  url: string | undefined;
}) {
  return (
    <div className="file-choice">
      <span>
        Attached:{" "}
        {url ? <a href={url}>{fileName}</a> : <strong>{fileName}</strong>}
      </span>
      {onRemove && (
        <button className="text-button" onClick={onRemove} type="button">
          Remove file
        </button>
      )}
    </div>
  );
}

function UnsavedFile({
  fileName,
  onRetry,
  signInPath,
}: {
  fileName: string;
  onRetry: () => void;
  signInPath: string | undefined;
}) {
  return (
    <div className="file-choice file-choice-attention" role="alert">
      <p>
        This browser could not save “{fileName}”.{" "}
        {signInPath
          ? "Signing in from here would lose it. Try saving again, or sign in first and attach it afterwards."
          : "Submit before you leave or reload this page, or you will need to attach it again."}
      </p>
      <div className="file-choice-actions">
        <button className="text-button" onClick={onRetry} type="button">
          Try saving again
        </button>
        {signInPath && (
          <Link className="text-button" to={signInPath}>
            Sign in first
          </Link>
        )}
      </div>
    </div>
  );
}

function UndeletedFile({ onRetry }: { onRetry: () => void }) {
  return (
    <div className="file-choice file-choice-attention" role="alert">
      <p>
        The file is no longer attached, but this browser could not delete its
        saved copy.
      </p>
      <button className="text-button" onClick={onRetry} type="button">
        Try deleting again
      </button>
    </div>
  );
}
