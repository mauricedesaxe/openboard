import type { RefObject } from "react";
import { Link } from "react-router";

export function MobileNavigation({
  onClose,
  onToggle,
  open,
  toggleRef,
}: {
  onClose: () => void;
  onToggle: () => void;
  open: boolean;
  toggleRef: RefObject<HTMLButtonElement | null>;
}) {
  return (
    <>
      <header className="mobile-topbar">
        <Link className="wordmark" to="/">
          <span className="wordmark-mark">OB</span>
          <span>OpenBoard</span>
        </Link>
        <button
          aria-expanded={open}
          aria-label="Open navigation"
          className="navigation-toggle"
          onClick={onToggle}
          ref={toggleRef}
          type="button"
        >
          {open ? "Close" : "Menu"}
        </button>
      </header>
      {open && (
        <button
          aria-label="Close navigation"
          className="navigation-scrim"
          onClick={onClose}
          tabIndex={-1}
          type="button"
        />
      )}
    </>
  );
}
