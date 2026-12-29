import { z } from "zod";

import { callTrpc, getResult, testEnvironment } from "./support";

type Organizer = { slug: string; cookie: string; userId: string };

/** Adds an accepted talk that can be placed on the event's agenda, and gives its program item id. */
export async function seedAcceptedSession(
  { slug, cookie, userId }: Organizer,
  title: string,
): Promise<string> {
  const database = testEnvironment.DB;
  const event = await database
    .prepare("SELECT id FROM events WHERE slug = ?")
    .bind(slug)
    .first<{ id: string }>();
  if (!event) throw new Error("Event fixture missing.");
  const now = Date.now();
  const cfpId = crypto.randomUUID();
  const submissionId = crypto.randomUUID();
  const programItemId = crypto.randomUUID();
  // An event takes no new track once it has a proposal, so its sessions share the first one.
  const track =
    (await database
      .prepare("SELECT id FROM tracks WHERE event_id = ?")
      .bind(event.id)
      .first<{ id: string }>()) ??
    getResult(
      (await callTrpc("tracks.create", { slug, name: "Systems" }, cookie)).body,
      z.object({ id: z.string() }),
    );
  await database
    .prepare(
      "INSERT INTO cfps (id, event_id, name, deadline, status, formats_json, custom_fields_json, structure_locked_at, created_at, updated_at) VALUES (?, ?, 'Agenda CFP', '2028-01-01T00:00:00.000Z', 'open', '[\"Talk\"]', '[]', ?, ?, ?) ON CONFLICT DO NOTHING",
    )
    .bind(cfpId, event.id, now, now, now)
    .run();
  const cfp = await database
    .prepare("SELECT id, updated_at AS revision FROM cfps WHERE event_id = ?")
    .bind(event.id)
    .first<{ id: string; revision: number }>();
  if (!cfp) throw new Error("CFP fixture missing.");
  await database.batch([
    database
      .prepare(
        "INSERT INTO submissions (id, event_id, cfp_id, cfp_revision, owner_user_id, client_draft_id, track_id, title, abstract, format, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'How versions work.', 'Talk', 'active', ?, ?)",
      )
      .bind(
        submissionId,
        event.id,
        cfp.id,
        cfp.revision,
        userId,
        crypto.randomUUID(),
        track.id,
        title,
        now,
        now,
      ),
    database
      .prepare(
        "INSERT INTO decisions (id, submission_id, status, revision, created_at, updated_at) VALUES (?, ?, 'accepted', 1, ?, ?)",
      )
      .bind(crypto.randomUUID(), submissionId, now, now),
    database
      .prepare(
        "INSERT INTO program_items (id, event_id, submission_id, created_at) VALUES (?, ?, ?, ?)",
      )
      .bind(programItemId, event.id, submissionId, now),
  ]);
  return programItemId;
}
