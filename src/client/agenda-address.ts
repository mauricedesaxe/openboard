import { useSearchParams } from "react-router";

import {
  clampVisibleStart,
  effectiveRoom,
  type WorkingAgenda,
} from "./agenda-calendar-model";

export type AgendaAddress = ReturnType<typeof useAgendaAddress>;

/** The open item, room and week, kept in the page address. */
export function useAgendaAddress(agenda: WorkingAgenda) {
  const [searchParams, setSearchParams] = useSearchParams();
  return {
    itemId: searchParams.get("item"),
    roomId: effectiveRoom(searchParams.get("room"), agenda.rooms),
    visibleStart: clampVisibleStart(
      searchParams.get("start"),
      agenda.startsOn,
      agenda.endsOn,
    ),
    update: (values: Record<string, string | null>) => {
      // Late answers call this, so it starts from the current address, not the one at render.
      const next = new URLSearchParams(window.location.search);
      for (const [key, value] of Object.entries(values)) {
        if (value) next.set(key, value);
        else next.delete(key);
      }
      setSearchParams(next, { replace: true });
    },
  };
}
