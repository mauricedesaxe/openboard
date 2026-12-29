import type { CustomField } from "../shared/cfps";
import type { FileChoice } from "../shared/submissions";

import { Field } from "./Field";
import {
  ProposalFileField,
  type ProposalFileActions,
} from "./ProposalFileField";
import { fieldErrorProps } from "./field-error";
import type { FileActivity } from "./use-proposal-files";

export const ABSTRACT_HINT =
  "Summarize what you will cover and what attendees will learn.";

type ProposalQuestionFile = {
  actions: ProposalFileActions;
  activity: FileActivity | undefined;
  choice: FileChoice | undefined;
  disabled?: boolean;
  keepsAnswers?: boolean;
  signInPath?: string | undefined;
  url?: string | undefined;
};

export function PublicCustomField({
  disabled,
  field,
  value,
  error,
  file,
  onChange,
}: {
  disabled: boolean;
  field: CustomField;
  value: string;
  error: string | undefined;
  file: ProposalQuestionFile;
  onChange: (value: string) => void;
}) {
  const question = {
    error,
    label: field.label,
    name: field.key,
    required: field.required,
  };
  if (field.type === "long_text")
    return (
      <Field {...question}>
        <textarea
          disabled={disabled}
          id={field.key}
          {...fieldErrorProps(field.key, error)}
          required={field.required}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
      </Field>
    );
  if (field.type === "single_select")
    return (
      <Field {...question}>
        <select
          disabled={disabled}
          id={field.key}
          {...fieldErrorProps(field.key, error)}
          required={field.required}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        >
          <option value="">Choose one</option>
          {field.options.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      </Field>
    );
  if (field.type === "file")
    return (
      <ProposalFileField
        {...file}
        disabled={disabled || (file.disabled ?? false)}
        error={error}
        field={field}
      />
    );
  return (
    <Field {...question}>
      <input
        disabled={disabled}
        id={field.key}
        {...fieldErrorProps(field.key, error)}
        required={field.required}
        value={value}
        onChange={(event) => onChange(event.target.value)}
      />
    </Field>
  );
}
