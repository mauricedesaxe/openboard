import { useId, useLayoutEffect, useRef } from "react";
import type { ReactNode } from "react";

export function ImpactDialog({
  children,
  confirmLabel,
  onClose,
  onConfirm,
  title,
}: {
  children: ReactNode;
  /** Left out when there is nothing to confirm. */
  confirmLabel: string | undefined;
  onClose: () => void;
  onConfirm: () => void;
  title: string;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  // The browser returns focus to the opening button only when the dialog closes
  // while still attached, which a layout effect's cleanup guarantees.
  useLayoutEffect(() => {
    const element = dialog.current;
    element?.showModal();
    // Opening focuses the first button, which scrolls long content past its start.
    element?.scrollTo(0, 0);
    return () => element?.close();
  }, []);

  return (
    <dialog
      aria-labelledby={titleId}
      className="impact-dialog"
      onCancel={(event) => {
        event.preventDefault();
        onClose();
      }}
      ref={dialog}
    >
      <h2 id={titleId}>{title}</h2>
      <div className="impact-dialog-copy">{children}</div>
      <div className="impact-dialog-actions">
        <button className="text-button" onClick={onClose} type="button">
          {confirmLabel === undefined ? "Close" : "Cancel"}
        </button>
        {confirmLabel !== undefined && (
          <button
            className="primary-button"
            onClick={() => {
              onConfirm();
              onClose();
            }}
            type="button"
          >
            {confirmLabel}
          </button>
        )}
      </div>
    </dialog>
  );
}
