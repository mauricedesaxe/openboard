import type { EventInput } from "../shared/events";

export function formatDeadline(value: string, timezone: string): string {
  return new Intl.DateTimeFormat(undefined, {
    day: "numeric",
    hour: "numeric",
    minute: "2-digit",
    month: "short",
    timeZoneName: "short",
    year: "numeric",
    timeZone: timezone,
  }).format(new Date(value));
}

export function formatEventValidationError(
  issue: { message: string; path: PropertyKey[] } | undefined,
): string {
  if (!issue) return "Check the event details.";

  const labels: Partial<Record<keyof EventInput, string>> = {
    name: "Event name",
    slug: "Slug",
    startsOn: "Start date",
    endsOn: "End date",
    timezone: "Timezone",
  };
  const label = Object.entries(labels).find(([name]) => name === issue.path[0]);
  return label ? `${label[1]}: ${issue.message}` : issue.message;
}
