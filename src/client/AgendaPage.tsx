import { useQuery } from "@tanstack/react-query";
import { Link, useParams, useSearchParams } from "react-router";

import { AgendaCalendar } from "./AgendaCalendar";
import { AgendaStatus } from "./AgendaStatus";
import { AgendaWorkspace } from "./AgendaWorkspace";
import {
  clampVisibleStart,
  derivePublicVisibleHours,
} from "./agenda-calendar-model";
import { useTRPC } from "./trpc";

export function AgendaPage() {
  const { slug = "" } = useParams();
  return <AgendaWorkspace key={slug} slug={slug} />;
}

export function PublicAgendaPage() {
  const { slug = "" } = useParams();
  const [searchParams, setSearchParams] = useSearchParams();
  const trpc = useTRPC();
  const agenda = useQuery(
    trpc.agendas.published.queryOptions(
      { slug },
      { retry: false, refetchOnWindowFocus: false },
    ),
  );
  if (agenda.isPending) return <AgendaStatus label="Opening public agenda" />;
  if (agenda.isError)
    return (
      <AgendaStatus
        label="Agenda not published"
        detail={agenda.error.message}
      />
    );
  const data = agenda.data;
  const roomsById = new Map(data.rooms.map((room) => [room.id, room]));
  const tracksById = new Map(data.tracks.map((track) => [track.id, track]));
  const view = searchParams.get("view") === "list" ? "list" : "calendar";
  const selectedId = searchParams.get("item");
  const selected = data.items.find((item) => item.id === selectedId) ?? null;
  const roomId = data.rooms.some((room) => room.id === searchParams.get("room"))
    ? (searchParams.get("room") ?? "")
    : "";
  const visibleStart = clampVisibleStart(
    searchParams.get("start"),
    data.event.startsOn,
    data.event.endsOn,
  );
  const visibleHours = derivePublicVisibleHours(
    data.items,
    data.event.timezone,
  );
  function updateUrl(values: Record<string, string | null>) {
    const next = new URLSearchParams(searchParams);
    for (const [key, value] of Object.entries(values)) {
      if (value) next.set(key, value);
      else next.delete(key);
    }
    setSearchParams(next);
  }
  return (
    <main className="public-agenda">
      <header className="public-agenda-header">
        <Link className="wordmark" to="/">
          <span className="wordmark-mark">OB</span>
          <span>{data.event.name}</span>
        </Link>
        <div>
          <div className="eyebrow">
            Published agenda · revision {data.revision}
          </div>
          <h1>Where to be next.</h1>
          <p>{data.event.timezone}</p>
        </div>
      </header>
      <div className="public-agenda-controls">
        <nav className="agenda-view-tabs" aria-label="Agenda views">
          {(["calendar", "list"] as const).map((candidate) => (
            <button
              aria-pressed={view === candidate}
              key={candidate}
              onClick={() => updateUrl({ view: candidate })}
              type="button"
            >
              {candidate}
            </button>
          ))}
        </nav>
        <label>
          Room
          <select
            onChange={(event) =>
              updateUrl({ room: event.target.value || null })
            }
            value={roomId}
          >
            <option value="">All rooms</option>
            {data.rooms.map((room) => (
              <option key={room.id} value={room.id}>
                {room.name}
              </option>
            ))}
          </select>
        </label>
      </div>
      <div
        className={`public-agenda-workspace${selected ? " has-inspector" : ""}`}
      >
        <AgendaCalendar
          editable={false}
          endsOn={data.event.endsOn}
          items={data.items.map((item) => ({
            id: item.id,
            kind: item.kind === "session" ? "program" : "service",
            title: item.title,
            roomId: item.roomId,
            roomName: item.roomId
              ? (roomsById.get(item.roomId)?.name ?? null)
              : null,
            startsAt: item.startsAt,
            endsAt: item.endsAt,
            trackName:
              item.kind === "session"
                ? (tracksById.get(item.trackId)?.name ?? null)
                : null,
            speakers: item.kind === "session" ? item.speakers : [],
          }))}
          onSelect={(id) => updateUrl({ item: id })}
          onVisibleStartChange={(start) => updateUrl({ start })}
          roomId={roomId}
          selectedId={selectedId}
          slotMaxTime={visibleHours.slotMaxTime}
          slotMinTime={visibleHours.slotMinTime}
          startsOn={data.event.startsOn}
          scrollTime={visibleHours.scrollTime}
          timezone={data.event.timezone}
          view={view}
          visibleStart={visibleStart}
        />
        {selected && (
          <aside className="agenda-inspector public-agenda-inspector">
            <button
              className="text-button"
              onClick={() => updateUrl({ item: null })}
              type="button"
            >
              Close
            </button>
            <div className="eyebrow">
              {selected.roomId
                ? (roomsById.get(selected.roomId)?.name ?? "All rooms")
                : "All rooms"}
              {selected.kind === "session" &&
              tracksById.get(selected.trackId)?.name
                ? ` · ${tracksById.get(selected.trackId)?.name}`
                : ""}
            </div>
            <h2>{selected.title}</h2>
            <p>
              {formatAgendaRange(
                selected.startsAt,
                selected.endsAt,
                data.event.timezone,
              )}
            </p>
            {selected.kind === "session" && selected.speakers.length > 0 && (
              <p>
                {selected.speakers
                  .map((speaker) => speaker.displayName)
                  .join(", ")}
              </p>
            )}
            {selected.kind === "session" && selected.abstract && (
              <p className="agenda-abstract">{selected.abstract}</p>
            )}
          </aside>
        )}
      </div>
    </main>
  );
}

function formatAgendaRange(
  start: string,
  end: string,
  timezone: string,
): string {
  const formatter = new Intl.DateTimeFormat("en", {
    weekday: "short",
    month: "short",
    day: "numeric",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: timezone,
  });
  return `${formatter.format(new Date(start))} – ${formatter.format(new Date(end))}`;
}
