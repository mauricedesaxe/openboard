import { Draggable } from "@fullcalendar/interaction";
import { useEffect, useRef, useState } from "react";
import type { RefObject } from "react";

import { unique, type WorkingAgenda } from "./agenda-calendar-model";
import { useDrawerFocus } from "./drawer-focus";

type UnplacedItem = WorkingAgenda["unplacedProgramItems"][number];

export const newServicePaletteId = "new-service";

export function AgendaPalette({
  drawerLayout,
  onClose,
  onPlace,
  open,
  openButton,
  unplaced,
}: {
  drawerLayout: boolean;
  onClose: () => void;
  onPlace: (paletteId: string) => void;
  open: boolean;
  openButton: RefObject<HTMLElement | null>;
  unplaced: UnplacedItem[];
}) {
  const [search, setSearch] = useState("");
  const [track, setTrack] = useState("");
  const paletteRef = useRef<HTMLElement>(null);
  const modal = drawerLayout && open;
  const items = unplaced.filter(
    (item) =>
      (!track || item.track === track) &&
      item.title.toLowerCase().includes(search.toLowerCase()),
  );
  useDrawerFocus({
    drawer: paletteRef,
    fallback: () => openButton.current,
    modal: true,
    onClose,
    open: modal,
  });
  usePaletteDragging(paletteRef);
  return (
    <aside
      className={`agenda-palette${open ? " is-open" : ""}`}
      inert={drawerLayout && !open}
      ref={paletteRef}
      {...(modal
        ? { "aria-label": "Add to agenda", "aria-modal": true, role: "dialog" }
        : {})}
    >
      <div className="agenda-palette-heading">
        <div>
          <div className="eyebrow">Unplaced</div>
          <h2>{items.length ? "Ready to place" : "Agenda complete"}</h2>
        </div>
        <button className="text-button" onClick={onClose} type="button">
          Close
        </button>
      </div>
      <input
        aria-label="Search unplaced items"
        onChange={(event) => setSearch(event.target.value)}
        placeholder="Search program"
        value={search}
      />
      <select
        aria-label="Filter unplaced items by track"
        onChange={(event) => setTrack(event.target.value)}
        value={track}
      >
        <option value="">All tracks</option>
        {unique(unplaced.map((item) => item.track)).map((option) => (
          <option key={option}>{option}</option>
        ))}
      </select>
      <PaletteItems items={items} onPlace={onPlace} />
    </aside>
  );
}

function PaletteItems({
  items,
  onPlace,
}: {
  items: UnplacedItem[];
  onPlace: (paletteId: string) => void;
}) {
  return (
    <>
      <button
        className="agenda-palette-item service-template"
        data-palette-id={newServicePaletteId}
        data-title="New service block"
        onClick={() => onPlace(newServicePaletteId)}
        type="button"
      >
        <strong>New service block</strong>
        <span>Drag, or press Enter to place at 09:00</span>
      </button>
      <div className="agenda-palette-items">
        {items.map((item) => (
          <button
            className="agenda-palette-item"
            data-palette-id={item.id}
            data-title={item.title}
            key={item.id}
            onClick={() => onPlace(item.id)}
            type="button"
          >
            <strong>{item.title}</strong>
            <span>
              {item.track} · {item.format}
            </span>
          </button>
        ))}
      </div>
    </>
  );
}

function usePaletteDragging(palette: RefObject<HTMLElement | null>) {
  useEffect(() => {
    if (!palette.current) return;
    const draggable = new Draggable(palette.current, {
      itemSelector: ".agenda-palette-item",
      eventData: (element) => ({
        title: element.getAttribute("data-title") ?? "Agenda item",
        duration: "01:00",
        extendedProps: { paletteId: element.getAttribute("data-palette-id") },
      }),
    });
    return () => draggable.destroy();
  }, [palette]);
}
