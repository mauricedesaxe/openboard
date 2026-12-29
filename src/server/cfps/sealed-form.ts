import {
  customFieldsSchema,
  isFileTypeCorrection,
  type CfpDefinitionInput,
} from "../../shared/cfps";

export function keepsSealedForm(
  stored: { customFieldsJson: string; formatsJson: string },
  input: CfpDefinitionInput,
): boolean {
  if (stored.formatsJson !== JSON.stringify(input.formats)) return false;
  if (stored.customFieldsJson === JSON.stringify(input.customFields))
    return true;
  const storedFields: unknown = JSON.parse(stored.customFieldsJson);
  return isFileTypeCorrection(
    customFieldsSchema.parse(storedFields),
    input.customFields,
  );
}
