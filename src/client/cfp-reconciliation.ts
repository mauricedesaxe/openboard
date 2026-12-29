import type { Cfp, CfpDefinitionInput, CustomField } from "../shared/cfps";

export type CfpPart = keyof CfpDefinitionInput;

export type SavedCfp = CfpDefinitionInput &
  Pick<Cfp, "revision" | "status" | "structureLocked"> & { id: string };

export type CfpReconciliation = {
  definition: CfpDefinitionInput;
  /** Parts only the saved version changed, now taken into the form. */
  adopted: CfpPart[];
  /** Parts both versions changed. The form keeps the local value. */
  overlapping: CfpPart[];
  /** Local changes the structure lock rules out. The form shows the saved value. */
  locked: CfpPart[];
};

export const cfpPartLabels: Record<CfpPart, string> = {
  name: "CFP name",
  deadline: "Deadline",
  formats: "Formats",
  customFields: "Custom fields",
};

const cfpParts = ["name", "deadline", "formats", "customFields"] as const;

export function sameCfpPart(
  part: CfpPart,
  left: CfpDefinitionInput,
  right: CfpDefinitionInput,
): boolean {
  return comparable(left, part) === comparable(right, part);
}

/**
 * The server trims text and returns fields in schema order, so a form that was
 * just saved can differ from its saved copy in spelling but not in meaning.
 */
function comparable(definition: CfpDefinitionInput, part: CfpPart): string {
  if (part === "deadline") {
    const instant = Date.parse(definition.deadline);
    return Number.isNaN(instant) ? definition.deadline : String(instant);
  }
  return JSON.stringify(definition[part], (_key, value: unknown) => {
    if (typeof value === "string") return value.trim();
    if (value === null || typeof value !== "object" || Array.isArray(value)) {
      return value;
    }
    return Object.fromEntries(
      Object.entries(value).sort(([left], [right]) => (left < right ? -1 : 1)),
    );
  });
}

export function reconcileCfpEdits({
  base,
  local,
  saved,
}: {
  base: CfpDefinitionInput;
  local: CfpDefinitionInput;
  saved: CfpDefinitionInput & { structureLocked: boolean };
}): CfpReconciliation {
  const adopted: CfpPart[] = [];
  const overlapping: CfpPart[] = [];
  const locked: CfpPart[] = [];

  for (const part of cfpParts) {
    if (sameCfpPart(part, local, saved)) continue;
    if (sameCfpPart(part, local, base)) adopted.push(part);
    else if (
      saved.structureLocked &&
      (part === "formats" || part === "customFields")
    )
      locked.push(part);
    else if (!sameCfpPart(part, saved, base)) overlapping.push(part);
  }

  const takesSaved = (part: CfpPart) =>
    adopted.includes(part) || locked.includes(part);
  return {
    definition: {
      name: (takesSaved("name") ? saved : local).name,
      deadline: (takesSaved("deadline") ? saved : local).deadline,
      formats: (takesSaved("formats") ? saved : local).formats,
      customFields: (takesSaved("customFields") ? saved : local).customFields,
    },
    adopted,
    overlapping,
    locked,
  };
}

export type CfpBuilderKeys = {
  byCfpId: Readonly<Record<string, string>>;
  blankCount: number;
  blankShown: boolean;
};

export const initialCfpBuilderKeys: CfpBuilderKeys = {
  byCfpId: {},
  blankCount: 0,
  blankShown: false,
};

/**
 * A refetch can publish a draft or replace the blank form with a draft from
 * another organizer. The builder must keep its key through both, because a
 * remount discards the edits in it.
 */
export function nextCfpBuilderKeys(
  keys: CfpBuilderKeys,
  { draftId, openId }: { draftId?: string; openId?: string },
): CfpBuilderKeys {
  const newDraft = draftId !== undefined && !(draftId in keys.byCfpId);
  const newOpen = openId !== undefined && !(openId in keys.byCfpId);
  const blankShown = draftId === undefined;
  if (!newDraft && !newOpen && blankShown === keys.blankShown) return keys;

  const adoptsBlank = newDraft && keys.blankShown;
  return {
    byCfpId: {
      ...keys.byCfpId,
      ...(newOpen ? { [openId]: openId } : {}),
      ...(newDraft
        ? { [draftId]: adoptsBlank ? cfpBlankBuilderKey(keys) : draftId }
        : {}),
    },
    blankCount: keys.blankCount + (adoptsBlank ? 1 : 0),
    blankShown,
  };
}

export function cfpBlankBuilderKey(keys: CfpBuilderKeys): string {
  return `blank-${keys.blankCount}`;
}

export function describeCustomField(
  field: CustomField,
  fields: CustomField[],
): string {
  const details = [
    field.type.replace("_", " "),
    field.required ? "required" : "optional",
  ];
  if (field.type === "single_select") details.push(field.options.join(" / "));
  if (field.type === "file") {
    details.push(
      `${field.acceptedTypes.join(", ")} up to ${field.maxSizeMb} MB`,
    );
  }
  if (field.condition) {
    const { fieldKey, equals } = field.condition;
    const source = fields.find(({ key }) => key === fieldKey);
    details.push(`only when ${source?.label ?? fieldKey} is ${equals}`);
  }
  return `${field.label} (${details.join(", ")})`;
}
