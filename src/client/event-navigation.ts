import {
  eventHomePath,
  ORGANIZER_CFP_AREA,
  RESERVED_EVENT_SLUG,
} from "../shared/event-routes";

export type NavigationEvent =
  | {
      name: string;
      slug: string;
      access: "owner" | "organizer" | "reviewer";
      permissions: Array<"organizer" | "reviewer">;
    }
  | {
      name: string;
      slug: string;
      access: "submitter";
      permissions: [];
      proposalPath: string;
    };

export type ReviewPath =
  "review" | "review/assignments" | "review/decisions" | "review/my-reviews";

export function hasEventPermission(
  event: NavigationEvent,
  permission: "organizer" | "reviewer",
): boolean {
  return event.permissions.some((candidate) => candidate === permission);
}

export function eventSlugFromPath(pathname: string): string | undefined {
  const [, slug, rest] = pathname.match(/^\/events\/([^/]+)(?:\/(.*))?$/) ?? [];
  return slug === RESERVED_EVENT_SLUG && !rest ? undefined : slug;
}

export function eventSwitchPath(
  pathname: string,
  event: NavigationEvent,
): string {
  const route = pathname.match(/^\/events\/[^/]+\/(.+)$/)?.[1] ?? "";
  const area = route.split("/")[0] ?? "";
  const organizerOnly = new Set([
    "tracks",
    "rooms",
    "cfp",
    "agenda",
    "readiness",
    "communications",
    "settings",
  ]);
  const ownerOnly = area === "team";
  if (
    (organizerOnly.has(area) && !hasEventPermission(event, "organizer")) ||
    (ownerOnly && event.access !== "owner")
  ) {
    return eventHomePath(event.slug);
  }
  const reviewPath = route.match(
    /^review(?:\/(?:assignments|decisions|my-reviews))?$/,
  )?.[0] as ReviewPath | undefined;
  if (reviewPath) {
    return reviewLandingPath(event.slug, reviewPath, event.permissions);
  }
  const targetArea = area === "cfp" ? ORGANIZER_CFP_AREA : route;
  return targetArea && targetArea !== "home"
    ? `/events/${event.slug}/${targetArea}`
    : eventHomePath(event.slug);
}

export function reviewLandingPath(
  slug: string,
  requestedPath: ReviewPath,
  permissions: Array<"organizer" | "reviewer">,
): string {
  const organizer = permissions.includes("organizer");
  const reviewer = permissions.includes("reviewer");
  const requestedForReviewer = requestedPath === "review/my-reviews";
  if (
    (requestedForReviewer && reviewer) ||
    (!requestedForReviewer && organizer)
  ) {
    return `/events/${slug}/${requestedPath}`;
  }
  if (organizer) return `/events/${slug}/review`;
  if (reviewer) return `/events/${slug}/review/my-reviews`;
  return eventHomePath(slug);
}
