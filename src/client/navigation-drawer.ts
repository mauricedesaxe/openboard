import { useRef, useState } from "react";

import { useDrawerFocus, useMediaQuery } from "./drawer-focus";

/** The app navigation, which narrow windows show as a drawer over the page. */
export function useNavigationDrawer() {
  const [open, setOpen] = useState(false);
  const panelRef = useRef<HTMLElement>(null);
  const toggleRef = useRef<HTMLButtonElement>(null);
  const narrow = useMediaQuery("(max-width: 1120px)");
  const close = () => setOpen(false);
  useDrawerFocus({
    drawer: panelRef,
    fallback: () => toggleRef.current,
    modal: true,
    onClose: close,
    open: narrow && open,
    toggle: toggleRef,
  });
  return {
    close,
    closed: narrow && !open,
    modal: narrow && open,
    open,
    panelRef,
    toggle: () => setOpen((current) => !current),
    toggleRef,
  };
}
