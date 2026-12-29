import type { CfpDefinitionInput } from "../shared/cfps";

import {
  cfpPartLabels,
  describeCustomField,
  type CfpPart,
} from "./cfp-reconciliation";
import { formatDeadline } from "./event-format";
import type { CfpEditConflict } from "./use-cfp-edit-conflict";

export function CfpConflictNotice({
  conflict,
  formId,
  onChoose,
  timezone,
}: {
  conflict: CfpEditConflict | undefined;
  formId: string;
  onChoose: (part: CfpPart, version: "local" | "saved") => void;
  timezone: string;
}) {
  if (!conflict) return null;
  const { adopted, choices, local, locked, overlapping, saved } = conflict;
  return (
    <section className="cfp-conflict" role="alert">
      <h3>
        {conflict.justLocked
          ? "A proposal arrived while you were editing. Nothing was saved."
          : "This CFP changed while you were editing. Nothing was saved."}
      </h3>
      {conflict.justPublished && (
        <p>It is now open. Saving updates the public form.</p>
      )}
      {adopted.map((part) => (
        <div key={part}>
          <h4>{cfpPartLabels[part]}: their change is now in your form</h4>
          <CfpPartValue definition={saved} part={part} timezone={timezone} />
        </div>
      ))}
      {locked.map((part) => (
        <div key={part}>
          <h4>{cfpPartLabels[part]}: locked, so your change cannot be saved</h4>
          <CfpPartValue definition={local} part={part} timezone={timezone} />
        </div>
      ))}
      {overlapping.map((part) => (
        <fieldset key={part}>
          <legend>{cfpPartLabels[part]}: you both changed this</legend>
          {(["local", "saved"] as const).map((version) => (
            <label key={version}>
              <input
                checked={choices[part] === version}
                name={`cfp-conflict-${formId}-${part}`}
                onChange={() => onChoose(part, version)}
                type="radio"
              />
              <span>
                {version === "local" ? "Keep yours" : "Use theirs"}
                <CfpPartValue
                  definition={conflict[version]}
                  part={part}
                  timezone={timezone}
                />
              </span>
            </label>
          ))}
        </fieldset>
      ))}
      <p>Your other edits are still in the form. Check it, then save again.</p>
    </section>
  );
}

function CfpPartValue({
  definition,
  part,
  timezone,
}: {
  definition: CfpDefinitionInput;
  part: CfpPart;
  timezone: string;
}) {
  switch (part) {
    case "name":
      return <strong>{definition.name}</strong>;
    case "deadline":
      return (
        <strong>
          {definition.deadline
            ? formatDeadline(definition.deadline, timezone)
            : "Not set"}
        </strong>
      );
    case "formats":
      return <strong>{definition.formats.join(", ")}</strong>;
    case "customFields":
      return definition.customFields.length === 0 ? (
        <strong>No custom fields</strong>
      ) : (
        <ul>
          {definition.customFields.map((field) => (
            <li key={field.key}>
              {describeCustomField(field, definition.customFields)}
            </li>
          ))}
        </ul>
      );
  }
}
