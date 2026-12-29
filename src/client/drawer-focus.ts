import {
  useEffect,
  useEffectEvent,
  useSyncExternalStore,
  type RefObject,
} from "react";

type OpenDrawer = {
  container: HTMLElement;
  modal: boolean;
  /** Where focus was in this drawer before another one opened over it. */
  lastFocus: HTMLElement | null;
};

/** Every open drawer, oldest first. Only the last one handles the keyboard. */
const openDrawers: OpenDrawer[] = [];

const focusableSelector =
  'a[href], button, input, select, textarea, [tabindex]:not([tabindex="-1"])';

export function useMediaQuery(query: string): boolean {
  return useSyncExternalStore(
    (onChange) => {
      const media = window.matchMedia(query);
      media.addEventListener("change", onChange);
      return () => media.removeEventListener("change", onChange);
    },
    () => window.matchMedia(query).matches,
  );
}

/**
 * While open, moves focus into the drawer, keeps Tab inside it when it is
 * modal, closes it on Escape and returns focus to where it was.
 */
export function useDrawerFocus({
  drawer,
  fallback,
  modal,
  onClose,
  open,
  takeFocus = true,
  toggle,
}: {
  drawer: RefObject<HTMLElement | null>;
  /** Takes focus when the element that opened the drawer no longer exists. */
  fallback?: () => HTMLElement | null | undefined;
  modal: boolean;
  onClose: () => void;
  open: boolean;
  takeFocus?: boolean;
  /** A control outside the drawer that stays reachable because it closes it. */
  toggle?: RefObject<HTMLElement | null>;
}) {
  const close = useEffectEvent(onClose);
  const findFallback = useEffectEvent(() => fallback?.());

  const shouldTakeFocus = useEffectEvent(() => takeFocus);
  const isModal = useEffectEvent(() => modal);

  useEffect(() => {
    const container = drawer.current;
    if (!open || !container) return;
    const takesFocus = shouldTakeFocus();
    const release = openDrawer(container, isModal(), takesFocus);
    return () => {
      const target = release();
      if (takesFocus)
        (target === "fallback" ? findFallback() : target)?.focus();
    };
  }, [drawer, open]);

  useEffect(() => {
    if (!open) return;
    function handleKey(event: KeyboardEvent) {
      // The drawer above may close on this same key before this one hears it.
      if (event.defaultPrevented) return;
      const active = document.activeElement;
      const container = drawer.current;
      if (!container || !ownsKeyboard(container, active)) return;
      const outside = toggle?.current;
      const inside = container.contains(active) || outside === active;
      if (event.key === "Escape" && (modal || inside)) {
        event.preventDefault();
        close();
      } else if (event.key === "Tab" && modal) {
        const stops = [
          ...(outside ? [outside] : []),
          ...focusableIn(container),
        ];
        keepTabInside(event, stops, inside);
      }
    }
    document.addEventListener("keydown", handleKey);
    return () => document.removeEventListener("keydown", handleKey);
  }, [drawer, modal, open, toggle]);
}

/** Puts a drawer on top. The answer takes it away again and says where focus belongs then. */
function openDrawer(
  container: HTMLElement,
  modal: boolean,
  takesFocus: boolean,
): () => HTMLElement | "fallback" | undefined {
  const entry: OpenDrawer = { container, modal, lastFocus: null };
  const rememberFocus = (event: FocusEvent) => {
    if (event.target instanceof HTMLElement) entry.lastFocus = event.target;
  };
  // A late answer can open a drawer in the page that the menu covers. It waits below the menu.
  const covered = container.closest("[inert]") !== null;
  const opener = covered ? null : document.activeElement;
  openDrawers.splice(openDrawers.length - (covered ? 1 : 0), 0, entry);
  container.addEventListener("focusin", rememberFocus);
  if (takesFocus && !covered && !inOtherDialog(opener)) {
    focusableIn(container)[0]?.focus();
  }
  return () => {
    const onTop = openDrawers.at(-1) === entry;
    openDrawers.splice(openDrawers.indexOf(entry), 1);
    container.removeEventListener("focusin", rememberFocus);
    if (!onTop) return undefined;
    const below = openDrawers.at(-1);
    if (below?.modal) {
      return below.lastFocus?.isConnected
        ? below.lastFocus
        : focusableIn(below.container)[0];
    }
    const canReturn =
      opener instanceof HTMLElement &&
      opener.isConnected &&
      opener !== document.body;
    return canReturn ? opener : "fallback";
  };
}

/** Whether the problem report, a dialog with its own keyboard handling, has focus. */
function inOtherDialog(active: Element | null) {
  const dialog = active?.closest('[aria-modal="true"]');
  return (
    Boolean(dialog) && !openDrawers.some((entry) => entry.container === dialog)
  );
}

/** Only the drawer on top handles keys. */
function ownsKeyboard(container: HTMLElement, active: Element | null) {
  return openDrawers.at(-1)?.container === container && !inOtherDialog(active);
}

function keepTabInside(
  event: KeyboardEvent,
  stops: HTMLElement[],
  inside: boolean,
) {
  const [first] = stops;
  const last = stops.at(-1);
  const edge = event.shiftKey ? first : last;
  if (inside && document.activeElement !== edge) return;
  event.preventDefault();
  (event.shiftKey ? last : first)?.focus();
}

function focusableIn(container: HTMLElement | null): HTMLElement[] {
  if (!container) return [];
  return [...container.querySelectorAll<HTMLElement>(focusableSelector)].filter(
    (element) =>
      !element.matches(":disabled") && element.getClientRects().length > 0,
  );
}
