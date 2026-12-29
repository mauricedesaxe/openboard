import { Link } from "react-router";

import { eventHomePath } from "../shared/event-routes";

export function EventHomeLink({
  label = "Back to event",
  slug,
}: {
  label?: string;
  slug: string;
}) {
  return (
    <Link className="arrow-link" to={eventHomePath(slug)}>
      ← {label}
    </Link>
  );
}
