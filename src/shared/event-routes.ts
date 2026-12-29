export const ORGANIZER_CFP_AREA = "cfp/manage";

/** The one event address that the Create event page, /events/new, already uses. */
export const RESERVED_EVENT_SLUG = "new";

/** An event stored before that address was reserved keeps its Home one level deeper. */
export function eventHomePath(slug: string): string {
  return slug === RESERVED_EVENT_SLUG
    ? `/events/${slug}/home`
    : `/events/${slug}`;
}

export function eventAreaPath(slug: string, area: string): string {
  return area ? `/events/${slug}/${area}` : eventHomePath(slug);
}
