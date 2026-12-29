import type { CustomField } from "../shared/cfps";

export function CfpFormNotices({
  impossibleQuestions = [],
  structureLocked = false,
}: {
  impossibleQuestions: CustomField[] | undefined;
  structureLocked: boolean | undefined;
}) {
  return (
    <>
      {structureLocked && (
        <p className="locked-form-note">
          A proposal has been submitted. Formats, tracks, and custom fields are
          locked. You can still update the CFP name and deadline
          {impossibleQuestions.length > 0 &&
            ", and choose file types where a question has none that work"}
          .
        </p>
      )}
      {impossibleQuestions.length > 0 && (
        <p className="file-choice file-choice-attention" role="status">
          {impossibleQuestions.some(({ required }) => required)
            ? "Applicants cannot submit this form."
            : "Applicants cannot answer part of this form."}{" "}
          Choose file types for{" "}
          {impossibleQuestions.map(({ label }) => `“${label}”`).join(", ")},
          then save.
        </p>
      )}
    </>
  );
}
