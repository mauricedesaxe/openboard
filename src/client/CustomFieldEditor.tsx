import { useState } from "react";

import {
  conditionSourceFields,
  isImpossibleFileField,
  type CustomField,
  type FileField,
} from "../shared/cfps";
import {
  fileTypeLabels,
  SUPPORTED_FILE_TYPES,
  usableFileTypes,
} from "../shared/files";

import { Field } from "./Field";

export function CommaSeparatedInput({
  disabled,
  id,
  initialValues,
  onValuesChange,
}: {
  disabled?: boolean | undefined;
  id: string;
  initialValues: string[];
  onValuesChange: (values: string[]) => void;
}) {
  const [text, setText] = useState(() => initialValues.join(", "));

  return (
    <input
      disabled={disabled}
      id={id}
      value={text}
      onChange={(event) => {
        const nextText = event.target.value;
        setText(nextText);
        onValuesChange(
          nextText
            .split(",")
            .map((value) => value.trim())
            .filter(Boolean),
        );
      }}
    />
  );
}

export function CustomFieldEditor({
  disabled,
  field,
  idPrefix,
  index,
  allFields,
  storedField,
  validationMessage,
  onChange,
  onRemove,
}: {
  disabled: boolean;
  field: CustomField;
  idPrefix: string;
  index: number;
  allFields: CustomField[];
  storedField: CustomField | undefined;
  validationMessage?: string | undefined;
  onChange: (field: CustomField) => void;
  onRemove: () => void;
}) {
  const sources = conditionSourceFields(allFields, index);
  const fieldId = (name: string) => `${idPrefix}-${name}-${index}`;
  return (
    <fieldset className="custom-field-card">
      <legend>{field.type.replace("_", " ")}</legend>
      {validationMessage && (
        <p className="form-error" role="alert">
          {validationMessage}
        </p>
      )}
      <Field label="Label" name={fieldId("field-label")}>
        <input
          disabled={disabled}
          id={fieldId("field-label")}
          value={field.label}
          onChange={(event) =>
            onChange({ ...field, label: event.target.value })
          }
        />
      </Field>
      {field.type === "single_select" && (
        <Field
          hint="Separate options with commas"
          label="Options"
          name={fieldId("field-options")}
        >
          <CommaSeparatedInput
            disabled={disabled}
            id={fieldId("field-options")}
            initialValues={field.options}
            key={field.key}
            onValuesChange={(options) =>
              onChange({
                ...field,
                options,
              })
            }
          />
        </Field>
      )}
      {field.type === "file" && (
        <>
          <FileTypesInput
            disabled={
              disabled && !(storedField && isImpossibleFileField(storedField))
            }
            field={field}
            storedField={storedField}
            onChange={(acceptedTypes) => onChange({ ...field, acceptedTypes })}
          />
          <Field label="Maximum MB" name={fieldId("field-size")}>
            <input
              disabled={disabled}
              id={fieldId("field-size")}
              min="1"
              max="10"
              type="number"
              value={field.maxSizeMb}
              onChange={(event) =>
                onChange({ ...field, maxSizeMb: Number(event.target.value) })
              }
            />
          </Field>
        </>
      )}
      <fieldset className="field-rules" disabled={disabled}>
        <label>
          <input
            checked={field.required}
            onChange={(event) =>
              onChange({ ...field, required: event.target.checked })
            }
            type="checkbox"
          />{" "}
          Required
        </label>
        <FieldConditionInput
          field={field}
          sources={sources}
          onChange={onChange}
        />
        {field.type !== "file" && (
          <ReviewerSharingInput
            field={field}
            hintId={fieldId("field-reviewers-hint")}
            onChange={onChange}
          />
        )}
        <button
          className="text-button danger-button"
          onClick={onRemove}
          type="button"
        >
          Remove field
        </button>
      </fieldset>
    </fieldset>
  );
}

function FieldConditionInput({
  field,
  sources,
  onChange,
}: {
  field: CustomField;
  sources: ReturnType<typeof conditionSourceFields>;
  onChange: (field: CustomField) => void;
}) {
  const condition = field.condition;
  const source = sources.find(
    (candidate) => candidate.key === condition?.fieldKey,
  );
  return (
    <>
      <label>
        Show when
        <select
          value={field.condition?.fieldKey ?? ""}
          onChange={(event) => {
            const nextSource = sources.find(
              (candidate) => candidate.key === event.target.value,
            );
            onChange({
              ...field,
              condition:
                nextSource?.type === "single_select"
                  ? {
                      fieldKey: nextSource.key,
                      equals: nextSource.options[0] ?? "",
                    }
                  : undefined,
            });
          }}
        >
          <option value="">Always visible</option>
          {sources.map((candidate) => (
            <option key={candidate.key} value={candidate.key}>
              {candidate.label}
            </option>
          ))}
        </select>
      </label>
      {sources.length === 0 && (
        <span className="field-rule-hint">
          Add a single-select field above this one to make it conditional.
        </span>
      )}
      {source?.type === "single_select" && condition && (
        <select
          aria-label="Condition value"
          value={condition.equals}
          onChange={(event) =>
            onChange({
              ...field,
              condition: { ...condition, equals: event.target.value },
            })
          }
        >
          {source.options.map((option) => (
            <option key={option}>{option}</option>
          ))}
        </select>
      )}
    </>
  );
}

function ReviewerSharingInput({
  field,
  hintId,
  onChange,
}: {
  field: Exclude<CustomField, FileField>;
  hintId: string;
  onChange: (field: CustomField) => void;
}) {
  return (
    <div className="field-rule-reviewers">
      <label>
        <input
          aria-describedby={hintId}
          checked={field.sharedWithReviewers ?? false}
          onChange={(event) =>
            onChange({
              ...field,
              sharedWithReviewers: event.target.checked || undefined,
            })
          }
          type="checkbox"
        />{" "}
        Show to reviewers
      </label>
      <span className="field-rule-hint" id={hintId}>
        Reviewers score without names. Leave this off if an answer could name
        its author.
      </span>
    </div>
  );
}

function FileTypesInput({
  disabled,
  field,
  storedField,
  onChange,
}: {
  disabled: boolean;
  field: FileField;
  storedField: CustomField | undefined;
  onChange: (acceptedTypes: string[]) => void;
}) {
  const refusedTypes =
    storedField?.type === "file"
      ? storedField.acceptedTypes.filter(
          (type) => usableFileTypes([type]).length === 0,
        )
      : [];
  return (
    <fieldset className="file-types" disabled={disabled}>
      <legend>Accepted file types</legend>
      {refusedTypes.length > 0 && (
        <p className="file-choice file-choice-attention">
          OpenBoard cannot accept {refusedTypes.join(", ")}.{" "}
          {storedField && isImpossibleFileField(storedField)
            ? `Applicants cannot answer this question until you choose at least one type below.${field.required ? " It stays required." : ""}`
            : "The types ticked below still work. Saving removes the rest."}
        </p>
      )}
      <div className="file-type-options">
        {SUPPORTED_FILE_TYPES.map((type) => (
          <label key={type}>
            <input
              checked={field.acceptedTypes.includes(type)}
              onChange={(event) =>
                onChange(
                  event.target.checked
                    ? [...field.acceptedTypes, type]
                    : field.acceptedTypes.filter((chosen) => chosen !== type),
                )
              }
              type="checkbox"
            />{" "}
            {fileTypeLabels([type])}
          </label>
        ))}
      </div>
    </fieldset>
  );
}
