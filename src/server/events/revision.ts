import { and, eq, exists } from "drizzle-orm";

import type { Database } from "../database/client";
import { events } from "../database/schema";

type EventVersion = { id: string; revision: number };

/** Keeps a deadline checked against dates or a zone that changed meanwhile from being saved. */
export function eventIsAtRevision(database: Database, event: EventVersion) {
  return exists(
    database
      .select({ id: events.id })
      .from(events)
      .where(and(eq(events.id, event.id), eq(events.revision, event.revision))),
  );
}

export async function eventChangedSince(
  database: Database,
  event: EventVersion,
): Promise<boolean> {
  const [latest] = await database
    .select({ revision: events.revision })
    .from(events)
    .where(eq(events.id, event.id))
    .limit(1);
  return latest?.revision !== event.revision;
}
