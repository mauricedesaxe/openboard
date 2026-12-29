import type { ReactNode } from "react";

import { fieldErrorId } from "./field-error";

export function Field({
  children,
  error,
  hint,
  label,
  name,
  required,
}: {
  children: ReactNode;
  error?: string | undefined;
  hint?: string;
  label: string;
  name: string;
  required?: boolean;
}) {
  return (
    <div className="field">
      <label htmlFor={name}>
        {label}
        {required && (
          <span aria-hidden="true" className="field-required">
            *
          </span>
        )}
      </label>
      {children}
      {error && (
        <p className="form-error" id={fieldErrorId(name)} role="alert">
          {error}
        </p>
      )}
      {hint && <span className="field-hint">{hint}</span>}
    </div>
  );
}
