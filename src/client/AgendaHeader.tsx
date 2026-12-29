import type { RefObject } from "react";
import { Link } from "react-router";

import { EventHomeLink } from "./EventHomeLink";
import type { AgendaAddress } from "./agenda-address";
import { addDays, maxDate, type WorkingAgenda } from "./agenda-calendar-model";

export function AgendaHeader({
  address,
  agenda,
  heading,
  onPublish,
  publishing,
  slug,
}: {
  address: AgendaAddress;
  agenda: WorkingAgenda;
  heading: RefObject<HTMLHeadingElement | null>;
  onPublish: () => void;
  publishing: boolean;
  slug: string;
}) {
  const conflicts = agenda.items.filter(
    (item) => !item.canceled && item.conflicts.length > 0,
  ).length;
  const blocked = agenda.items.some((item) => item.problems.length > 0);
  return (
    <>
      <div className="agenda-page-nav">
        <EventHomeLink label="Event overview" slug={slug} />
        <Link className="text-button" to={`/events/${slug}/schedule`}>
          View public agenda
        </Link>
      </div>
      <header className="agenda-calendar-header">
        <div>
          <div className="eyebrow">
            Working agenda · revision {agenda.revision}
          </div>
          <h1 ref={heading} tabIndex={-1}>
            Shape the event.
          </h1>
          <p>{agenda.timezone}</p>
        </div>
        <div className="agenda-header-controls">
          <RangeControls address={address} agenda={agenda} />
          <button
            className="primary-button"
            disabled={publishing || conflicts > 0 || blocked}
            onClick={onPublish}
            type="button"
          >
            {publishing ? "Publishing…" : "Publish agenda"}
          </button>
        </div>
      </header>
      <div className="agenda-publication-summary">
        <strong>{conflicts} conflicts</strong>
        <span>{agenda.unplacedProgramItems.length} unplaced</span>
        {conflicts > 0 && <span>Resolve conflicts before publication.</span>}
      </div>
    </>
  );
}

function RangeControls({
  address: { roomId, update, visibleStart },
  agenda: { endsOn, rooms, startsOn },
}: {
  address: AgendaAddress;
  agenda: WorkingAgenda;
}) {
  return (
    <>
      <label>
        Room
        <select
          onChange={(event) => update({ room: event.target.value || null })}
          value={roomId}
        >
          <option value="">All rooms</option>
          {rooms.map((room) => (
            <option key={room.id} value={room.id}>
              {room.name}
              {room.archived ? " (archived)" : ""}
            </option>
          ))}
        </select>
      </label>
      <div className="agenda-range-controls">
        <button
          className="text-button"
          disabled={visibleStart === startsOn}
          onClick={() =>
            update({ start: maxDate(startsOn, addDays(visibleStart, -7)) })
          }
          type="button"
        >
          Previous
        </button>
        <button
          className="text-button"
          disabled={addDays(visibleStart, 7) > endsOn}
          onClick={() => update({ start: addDays(visibleStart, 7) })}
          type="button"
        >
          Next
        </button>
      </div>
    </>
  );
}
