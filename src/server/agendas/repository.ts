import {
  and,
  asc,
  desc,
  eq,
  inArray,
  isNotNull,
  isNull,
  or,
  sql,
} from "drizzle-orm";

import type {
  AgendaItemActionInput,
  AgendaItemId,
  AgendaItemProblem,
  AgendaTimesResolution,
  MoveAgendaItemInput,
  PlaceProgramItemInput,
  PlaceServiceBlockInput,
  PublishAgendaInput,
  UpdateServiceBlockInput,
} from "../../shared/agendas";
import { agendaItemIdSchema, resolveAgendaTimes } from "../../shared/agendas";
import type { CommunicationPurpose } from "../../shared/communications";
import type { UserId } from "../../shared/events";
import { renderTemplate } from "../communications/repository";
import { boundedStatements } from "../database/bounded-statements";
import type { Database } from "../database/client";
import { databaseErrorText } from "../database/errors";
import {
  agendaDeliveryWork,
  agendaItems,
  agendaPublications,
  communicationTemplates,
  calendarSyncStates,
  decisions,
  programItems,
  publishedAgendaItems,
  publishedAgendaSpeakers,
  rooms,
  speakerProfiles,
  submissions,
  submissionSpeakers,
  tracks,
  user,
} from "../database/schema";
import { findEventForOrganizer } from "../events/repository";
import {
  currentTraceContext,
  reportOperationalFailure,
} from "../observability";
import { speakerHeadshotUrl } from "../speaker-profiles/repository";

import { deriveConflicts } from "./conflicts";
import {
  publicationProblems,
  validateForPublication,
} from "./publication-checks";

export type AgendaWriteError =
  | "agenda_changed"
  | "agenda_item_changed"
  | "agenda_item_not_found"
  | "invalid_agenda_item"
  | "not_found"
  | "persistence_failed"
  | "room_conflict"
  | "service_block_deleted"
  | "speaker_conflict"
  | AgendaItemProblem;

type AgendaWriteResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: AgendaWriteError; itemTitle?: string };

type WorkingItem = Awaited<
  ReturnType<typeof loadWorkingAgenda>
>["working"]["items"][number];

export async function getWorkingAgenda(
  database: Database,
  actorUserId: UserId,
  slug: string,
) {
  const event = await findEventForOrganizer(database, actorUserId, slug);
  if (!event) return undefined;
  return (await loadWorkingAgenda(database, event)).working;
}

export async function getAgendaPublicationStatus(
  database: Database,
  actorUserId: UserId,
  slug: string,
) {
  const event = await findEventForOrganizer(database, actorUserId, slug);
  if (!event) return undefined;
  const [publication] = await database
    .select({
      revision: agendaPublications.revision,
      publishedAt: agendaPublications.createdAt,
    })
    .from(agendaPublications)
    .where(
      and(
        eq(agendaPublications.eventId, event.id),
        eq(agendaPublications.finalized, true),
      ),
    )
    .orderBy(desc(agendaPublications.revision))
    .limit(1);
  return publication
    ? {
        revision: publication.revision,
        publishedAt: publication.publishedAt.toISOString(),
      }
    : null;
}

export async function placeProgramItem(
  database: Database,
  actorUserId: UserId,
  input: PlaceProgramItemInput,
): Promise<AgendaWriteResult<{ id: AgendaItemId; revision: number }>> {
  const event = await findEventForOrganizer(database, actorUserId, input.slug);
  if (!event) return { ok: false, error: "not_found" };
  const times = resolveAgendaTimes(input, event);
  if (!times.ok) return { ok: false, error: times.problem };
  const [programItem] = await database
    .select({ id: programItems.id })
    .from(programItems)
    .where(
      and(
        eq(programItems.id, input.programItemId),
        eq(programItems.eventId, event.id),
      ),
    )
    .limit(1);
  if (!programItem) {
    return { ok: false, error: "program_item_unavailable" };
  }
  const [existingPlacement] = await database
    .select({
      id: agendaItems.id,
      placed: agendaItems.placed,
      revision: agendaItems.revision,
    })
    .from(agendaItems)
    .where(
      and(
        eq(agendaItems.programItemId, input.programItemId),
        eq(agendaItems.eventId, event.id),
        eq(agendaItems.agendaId, event.agendaId),
      ),
    )
    .limit(1);
  if (existingPlacement?.placed) {
    return { ok: false, error: "program_item_unavailable" };
  }
  const seenRevision = input.expectedRevision ?? input.seenRevision;
  if (
    seenRevision !== undefined &&
    seenRevision !== (existingPlacement?.revision ?? 0)
  ) {
    return { ok: false, error: "agenda_item_changed" };
  }
  const id = (existingPlacement?.id ?? crypto.randomUUID()) as AgendaItemId;
  const now = new Date();
  try {
    if (existingPlacement) {
      const placed = await placeAgain(
        database,
        event,
        existingPlacement,
        input,
        now,
      );
      return placed
        ? { ok: true, value: { id, revision: existingPlacement.revision + 1 } }
        : { ok: false, error: "program_item_unavailable" };
    }
    await database.insert(agendaItems).values({
      id,
      agendaId: event.agendaId,
      eventId: event.id,
      kind: "program",
      programItemId: input.programItemId,
      roomId: input.roomId,
      startsAtLocal: input.startsAtLocal,
      endsAtLocal: input.endsAtLocal,
      createdAt: now,
      updatedAt: now,
    });
    return { ok: true, value: { id, revision: 1 } };
  } catch (error: unknown) {
    return { ok: false, error: agendaItemPersistenceError(error) };
  }
}

async function placeAgain(
  database: Database,
  event: { id: string; agendaId: string },
  placement: { id: string; revision: number },
  input: PlaceProgramItemInput,
  now: Date,
): Promise<boolean> {
  const result = await database
    .update(agendaItems)
    .set({
      placed: true,
      roomId: input.roomId,
      startsAtLocal: input.startsAtLocal,
      endsAtLocal: input.endsAtLocal,
      // An Undo puts the session back as it was. A new placement always starts active.
      ...(input.expectedRevision === undefined ? { canceledAt: null } : {}),
      revision: sql`${agendaItems.revision} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(agendaItems.id, placement.id),
        eq(agendaItems.eventId, event.id),
        eq(agendaItems.agendaId, event.agendaId),
        eq(agendaItems.placed, false),
        eq(agendaItems.revision, placement.revision),
      ),
    );
  return result.meta.changes > 0;
}

export async function placeServiceBlock(
  database: Database,
  actorUserId: UserId,
  input: PlaceServiceBlockInput,
): Promise<AgendaWriteResult<{ id: AgendaItemId; revision: number }>> {
  const event = await findEventForOrganizer(database, actorUserId, input.slug);
  if (!event) return { ok: false, error: "not_found" };
  const times = resolveAgendaTimes(input, event);
  if (!times.ok) return { ok: false, error: times.problem };
  const id =
    input.agendaItemId ?? agendaItemIdSchema.parse(crypto.randomUUID());
  const now = new Date();
  try {
    await database.insert(agendaItems).values({
      id,
      agendaId: event.agendaId,
      eventId: event.id,
      kind: "service",
      serviceScope: input.scope.type,
      serviceTitle: input.title,
      roomId: input.scope.type === "room" ? input.scope.roomId : null,
      startsAtLocal: input.startsAtLocal,
      endsAtLocal: input.endsAtLocal,
      createdAt: now,
      updatedAt: now,
    });
    return { ok: true, value: { id, revision: 1 } };
  } catch (error: unknown) {
    // A retry finds the block that the first try added before its answer was lost.
    const holder = input.agendaItemId && (await findAgendaItem(database, id));
    if (!holder) return { ok: false, error: agendaItemPersistenceError(error) };
    if (holder.agendaId !== event.agendaId || holder.kind !== "service") {
      return { ok: false, error: "invalid_agenda_item" };
    }
    if (!holder.placed) return { ok: false, error: "service_block_deleted" };
    // The first version, not the current one, so an Undo cannot delete later changes unseen.
    return { ok: true, value: { id, revision: 1 } };
  }
}

async function findAgendaItem(database: Database, id: AgendaItemId) {
  const [item] = await database
    .select({
      agendaId: agendaItems.agendaId,
      kind: agendaItems.kind,
      placed: agendaItems.placed,
    })
    .from(agendaItems)
    .where(eq(agendaItems.id, id))
    .limit(1);
  return item;
}

export async function moveAgendaItem(
  database: Database,
  actorUserId: UserId,
  input: MoveAgendaItemInput,
): Promise<AgendaWriteResult<{ moved: true; revision: number }>> {
  const event = await findEventForOrganizer(database, actorUserId, input.slug);
  if (!event) return { ok: false, error: "not_found" };
  const times = resolveAgendaTimes(input, event);
  if (!times.ok) return { ok: false, error: times.problem };
  const [item] = await database
    .select({
      kind: agendaItems.kind,
      revision: agendaItems.revision,
      serviceScope: agendaItems.serviceScope,
    })
    .from(agendaItems)
    .where(
      and(
        eq(agendaItems.id, input.agendaItemId),
        eq(agendaItems.agendaId, event.agendaId),
        eq(agendaItems.placed, true),
      ),
    )
    .limit(1);
  if (!item) return { ok: false, error: "agenda_item_not_found" };
  if (item.revision !== input.expectedRevision) {
    return { ok: false, error: "agenda_item_changed" };
  }
  if (
    item.kind === "service" &&
    item.serviceScope === "event" &&
    input.roomId
  ) {
    return { ok: false, error: "invalid_agenda_item" };
  }
  if (
    item.kind === "service" &&
    item.serviceScope === "room" &&
    !input.roomId
  ) {
    return { ok: false, error: "missing_room" };
  }
  const now = new Date();
  try {
    const result = await database
      .update(agendaItems)
      .set({
        roomId: input.roomId,
        startsAtLocal: input.startsAtLocal,
        endsAtLocal: input.endsAtLocal,
        revision: sql`${agendaItems.revision} + 1`,
        updatedAt: now,
      })
      .where(
        and(
          eq(agendaItems.id, input.agendaItemId),
          eq(agendaItems.agendaId, event.agendaId),
          eq(agendaItems.placed, true),
          eq(agendaItems.revision, input.expectedRevision),
        ),
      );
    return result.meta.changes > 0
      ? {
          ok: true,
          value: { moved: true, revision: input.expectedRevision + 1 },
        }
      : staleItemError(database, event.agendaId, input.agendaItemId);
  } catch (error: unknown) {
    return { ok: false, error: agendaItemPersistenceError(error) };
  }
}

export async function updateServiceBlock(
  database: Database,
  actorUserId: UserId,
  input: UpdateServiceBlockInput,
): Promise<AgendaWriteResult<{ revision: number }>> {
  const event = await findEventForOrganizer(database, actorUserId, input.slug);
  if (!event) return { ok: false, error: "not_found" };
  const times = resolveAgendaTimes(input, event);
  if (!times.ok) return { ok: false, error: times.problem };
  try {
    const result = await database
      .update(agendaItems)
      .set({
        serviceTitle: input.title,
        serviceScope: input.scope.type,
        roomId: input.scope.type === "room" ? input.scope.roomId : null,
        startsAtLocal: input.startsAtLocal,
        endsAtLocal: input.endsAtLocal,
        revision: sql`${agendaItems.revision} + 1`,
        updatedAt: new Date(),
      })
      .where(
        and(
          eq(agendaItems.id, input.agendaItemId),
          eq(agendaItems.agendaId, event.agendaId),
          eq(agendaItems.kind, "service"),
          eq(agendaItems.placed, true),
          eq(agendaItems.revision, input.expectedRevision),
        ),
      );
    if (result.meta.changes > 0) {
      return { ok: true, value: { revision: input.expectedRevision + 1 } };
    }
    return staleItemError(database, event.agendaId, input.agendaItemId);
  } catch (error: unknown) {
    return { ok: false, error: agendaItemPersistenceError(error) };
  }
}

export async function unplaceProgramItem(
  database: Database,
  actorUserId: UserId,
  input: AgendaItemActionInput,
): Promise<AgendaWriteResult<{ unplaced: true; revision: number }>> {
  const event = await findEventForOrganizer(database, actorUserId, input.slug);
  if (!event) return { ok: false, error: "not_found" };
  const result = await database
    .update(agendaItems)
    .set({
      placed: false,
      revision: sql`${agendaItems.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(agendaItems.id, input.agendaItemId),
        eq(agendaItems.agendaId, event.agendaId),
        eq(agendaItems.kind, "program"),
        eq(agendaItems.placed, true),
        eq(agendaItems.revision, input.expectedRevision),
      ),
    );
  return result.meta.changes > 0
    ? {
        ok: true,
        value: { unplaced: true, revision: input.expectedRevision + 1 },
      }
    : staleItemError(database, event.agendaId, input.agendaItemId);
}

export async function setProgramPlacementCanceled(
  database: Database,
  actorUserId: UserId,
  input: AgendaItemActionInput,
  canceled: boolean,
): Promise<
  AgendaWriteResult<{ canceled: boolean; revision: number; changed: boolean }>
> {
  const event = await findEventForOrganizer(database, actorUserId, input.slug);
  if (!event) return { ok: false, error: "not_found" };
  const now = new Date();
  const result = await database
    .update(agendaItems)
    .set({
      canceledAt: canceled ? now : null,
      revision: sql`${agendaItems.revision} + 1`,
      updatedAt: now,
    })
    .where(
      and(
        eq(agendaItems.id, input.agendaItemId),
        eq(agendaItems.agendaId, event.agendaId),
        eq(agendaItems.kind, "program"),
        eq(agendaItems.placed, true),
        eq(agendaItems.revision, input.expectedRevision),
        canceled
          ? isNull(agendaItems.canceledAt)
          : isNotNull(agendaItems.canceledAt),
      ),
    );
  if (result.meta.changes > 0) {
    return {
      ok: true,
      value: { canceled, revision: input.expectedRevision + 1, changed: true },
    };
  }
  const [current] = await database
    .select({
      canceledAt: agendaItems.canceledAt,
      revision: agendaItems.revision,
    })
    .from(agendaItems)
    .where(
      and(
        eq(agendaItems.id, input.agendaItemId),
        eq(agendaItems.agendaId, event.agendaId),
        eq(agendaItems.kind, "program"),
        eq(agendaItems.placed, true),
      ),
    )
    .limit(1);
  if (!current) return { ok: false, error: "agenda_item_not_found" };
  // One version later and already in the asked state means only this change happened, such as
  // when its first answer was lost. Any later version holds changes the person has not seen.
  const alreadyDone =
    (current.canceledAt !== null) === canceled &&
    current.revision <= input.expectedRevision + 1;
  return alreadyDone
    ? {
        ok: true,
        value: { canceled, revision: current.revision, changed: false },
      }
    : { ok: false, error: "agenda_item_changed" };
}

export async function removeServiceBlock(
  database: Database,
  actorUserId: UserId,
  input: AgendaItemActionInput,
): Promise<AgendaWriteResult<{ removed: true }>> {
  const event = await findEventForOrganizer(database, actorUserId, input.slug);
  if (!event) return { ok: false, error: "not_found" };
  // The row stays, so a late retry of the request that added this block cannot add it again.
  const result = await database
    .update(agendaItems)
    .set({
      placed: false,
      revision: sql`${agendaItems.revision} + 1`,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(agendaItems.id, input.agendaItemId),
        eq(agendaItems.agendaId, event.agendaId),
        eq(agendaItems.kind, "service"),
        eq(agendaItems.placed, true),
        eq(agendaItems.revision, input.expectedRevision),
      ),
    );
  return result.meta.changes > 0
    ? { ok: true, value: { removed: true } }
    : staleItemError(database, event.agendaId, input.agendaItemId);
}

/** Tells a version conflict apart from a missing item after a conditional write matched no row. */
async function staleItemError(
  database: Database,
  agendaId: string,
  agendaItemId: AgendaItemId,
): Promise<{ ok: false; error: AgendaWriteError }> {
  const [current] = await database
    .select({ id: agendaItems.id })
    .from(agendaItems)
    .where(
      and(
        eq(agendaItems.id, agendaItemId),
        eq(agendaItems.agendaId, agendaId),
        eq(agendaItems.placed, true),
      ),
    )
    .limit(1);
  return {
    ok: false,
    error: current ? "agenda_item_changed" : "agenda_item_not_found",
  };
}

export async function publishAgenda(
  database: Database,
  actorUserId: UserId,
  input: PublishAgendaInput,
): Promise<AgendaWriteResult<{ revision: number; deliveryWork: number }>> {
  const event = await findEventForOrganizer(database, actorUserId, input.slug);
  if (!event) return { ok: false, error: "not_found" };
  const { working, times } = await loadWorkingAgenda(database, event, false);
  if (working.revision !== input.expectedRevision) {
    return { ok: false, error: "agenda_changed" };
  }
  const validation = validateForPublication(working.items);
  if (!validation.ok) return validation;

  const publicationStateRows = await database
    .select({
      publicationId: agendaPublications.id,
      revision: agendaPublications.revision,
      agendaItemId: calendarSyncStates.agendaItemId,
      uid: calendarSyncStates.uid,
      sequence: calendarSyncStates.sequence,
      canceled: calendarSyncStates.canceled,
      fingerprint: calendarSyncStates.fingerprint,
    })
    .from(agendaPublications)
    .leftJoin(
      agendaItems,
      eq(agendaItems.agendaId, agendaPublications.agendaId),
    )
    .leftJoin(
      calendarSyncStates,
      eq(calendarSyncStates.agendaItemId, agendaItems.id),
    )
    .where(
      and(
        eq(agendaPublications.agendaId, event.agendaId),
        sql`${agendaPublications.revision} = (
          SELECT MAX(latest.revision)
          FROM agenda_publications AS latest
          WHERE latest.agenda_id = ${event.agendaId}
        )`,
      ),
    );
  const previousStates = publicationStateRows.flatMap((row) =>
    row.agendaItemId &&
    row.uid &&
    row.sequence !== null &&
    row.canceled !== null &&
    row.fingerprint
      ? [
          {
            agendaItemId: row.agendaItemId,
            uid: row.uid,
            sequence: row.sequence,
            canceled: row.canceled,
            fingerprint: row.fingerprint,
          },
        ]
      : [],
  );
  const previousRecipientRows =
    previousStates.length === 0
      ? []
      : await database
          .select({
            agendaItemId: agendaDeliveryWork.agendaItemId,
            recipientKey: agendaDeliveryWork.recipientKey,
            recipientUserId: agendaDeliveryWork.recipientUserId,
            destination: agendaDeliveryWork.destination,
            recipientName: agendaDeliveryWork.recipientName,
            action: agendaDeliveryWork.action,
            sequence: agendaDeliveryWork.calendarSequence,
          })
          .from(agendaDeliveryWork)
          .innerJoin(
            agendaItems,
            eq(agendaItems.id, agendaDeliveryWork.agendaItemId),
          )
          .where(eq(agendaItems.agendaId, event.agendaId));
  const publicationId = crypto.randomUUID();
  const revision = (publicationStateRows[0]?.revision ?? 0) + 1;
  const now = new Date();
  const currentSnapshots = working.items.map((item) =>
    snapshotItem(item, times.get(item.id)),
  );
  const currentAgendaItemIds = new Set(
    currentSnapshots.map((snapshot) => snapshot.agendaItemId),
  );
  const removedPublishedItems = publicationStateRows[0]?.publicationId
    ? await database
        .select()
        .from(publishedAgendaItems)
        .where(
          and(
            eq(
              publishedAgendaItems.publicationId,
              publicationStateRows[0].publicationId,
            ),
            eq(publishedAgendaItems.kind, "program"),
          ),
        )
    : [];
  const removedSnapshots = removedPublishedItems.flatMap((item) =>
    currentAgendaItemIds.has(item.agendaItemId) || item.canceled
      ? []
      : [
          {
            id: crypto.randomUUID(),
            agendaItemId: item.agendaItemId,
            kind: "program" as const,
            programItemId: item.programItemId,
            title: item.title,
            abstract: item.abstract,
            format: item.format,
            trackId: item.trackId,
            trackName: item.trackName,
            trackPosition: item.trackPosition,
            roomId: item.roomId,
            roomName: item.roomName,
            roomPosition: item.roomPosition,
            startsAt: item.startsAt,
            endsAt: item.endsAt,
            canceled: true,
            speakers: [],
          },
        ],
  );
  const snapshots = currentSnapshots;
  const agendaTemplates = await database
    .select()
    .from(communicationTemplates)
    .where(
      and(
        eq(communicationTemplates.eventId, event.id),
        inArray(communicationTemplates.purpose, [
          "agenda_invitation",
          "agenda_update",
          "agenda_cancellation",
        ]),
      ),
    );
  const calendarChanges = [...snapshots, ...removedSnapshots].flatMap(
    (snapshot) => {
      if (snapshot.kind !== "program") return [];
      const recipients = snapshotRecipients(snapshot);
      const previous = previousStates.find(
        (state) => state.agendaItemId === snapshot.agendaItemId,
      );
      if (!previous && snapshot.canceled) return [];
      const fingerprint = JSON.stringify({
        title: snapshot.title,
        room: snapshot.roomName,
        startsAt: snapshot.startsAt,
        endsAt: snapshot.endsAt,
        canceled: snapshot.canceled,
        abstract: snapshot.abstract,
        format: snapshot.format,
        track: snapshot.trackName,
        speakers: snapshot.speakers.map((speaker) => speaker.displayName),
        recipients: recipients.map(({ destination, name }) => ({
          destination,
          name,
        })),
      });
      if (previous?.fingerprint === fingerprint) return [];
      const sequence = (previous?.sequence ?? -1) + 1;
      const uid = previous?.uid ?? `${snapshot.agendaItemId}@openboard`;
      const action = !previous
        ? "publish"
        : snapshot.canceled
          ? "cancel"
          : previous.canceled
            ? "restore"
            : "update";
      return [
        { snapshot, recipients, fingerprint, sequence, uid, action } as const,
      ];
    },
  );
  const calendarMetadata = new Map(
    snapshots.flatMap((snapshot) => {
      if (snapshot.kind !== "program") return [];
      const change = calendarChanges.find(
        (candidate) =>
          candidate.snapshot.agendaItemId === snapshot.agendaItemId,
      );
      const previous = previousStates.find(
        (state) => state.agendaItemId === snapshot.agendaItemId,
      );
      const metadata = change ?? previous;
      return metadata
        ? [
            [
              snapshot.agendaItemId,
              { uid: metadata.uid, sequence: metadata.sequence },
            ] as const,
          ]
        : [];
    }),
  );

  const publicationStatement = database.insert(agendaPublications).values({
    id: publicationId,
    agendaId: event.agendaId,
    eventId: event.id,
    revision,
    workingRevision: input.expectedRevision,
    eventName: event.name,
    timezone: event.timezone,
    startsOn: event.startsOn,
    endsOn: event.endsOn,
    publishedByUserId: actorUserId,
    createdAt: now,
    requiresFinalization: true,
  });
  const snapshotValues = snapshots.map((snapshot) => ({
    id: snapshot.id,
    publicationId,
    agendaItemId: snapshot.agendaItemId,
    kind: snapshot.kind,
    programItemId: snapshot.programItemId,
    title: snapshot.title,
    abstract: snapshot.abstract,
    format: snapshot.format,
    trackId: snapshot.trackId,
    trackName: snapshot.trackName,
    trackPosition: snapshot.trackPosition,
    roomId: snapshot.roomId,
    roomName: snapshot.roomName,
    roomPosition: snapshot.roomPosition,
    startsAt: snapshot.startsAt,
    endsAt: snapshot.endsAt,
    canceled: snapshot.canceled,
    calendarUid: calendarMetadata.get(snapshot.agendaItemId)?.uid,
    calendarSequence: calendarMetadata.get(snapshot.agendaItemId)?.sequence,
  }));
  const speakerValues = snapshots.flatMap((snapshot) =>
    snapshot.speakers.map((speaker) => ({
      id: crypto.randomUUID(),
      publishedAgendaItemId: snapshot.id,
      submissionSpeakerId: speaker.id,
      sourceClaimedUserId: speaker.claimedUserId,
      displayName: speaker.displayName,
      bio: speaker.bio,
      headshotUrl: speaker.headshotUrl,
      position: speaker.position,
    })),
  );
  const snapshotStatements = boundedStatements(snapshotValues, (values) =>
    database.insert(publishedAgendaItems).values(values),
  );
  const speakerStatements = boundedStatements(speakerValues, (values) =>
    database.insert(publishedAgendaSpeakers).values(values),
  );
  const calendarStateStatements = boundedStatements(
    calendarChanges.map((change) => ({
      agendaItemId: change.snapshot.agendaItemId,
      uid: change.uid,
      sequence: change.sequence,
      canceled: change.snapshot.canceled,
      fingerprint: change.fingerprint,
      publicationId,
      updatedAt: now,
    })),
    (values) =>
      database
        .insert(calendarSyncStates)
        .values(values)
        .onConflictDoUpdate({
          target: calendarSyncStates.agendaItemId,
          set: {
            sequence: sql`excluded.sequence`,
            canceled: sql`excluded.canceled`,
            fingerprint: sql`excluded.fingerprint`,
            publicationId: sql`excluded.publication_id`,
            updatedAt: sql`excluded.updated_at`,
          },
        }),
  );
  const deliveryValues = calendarChanges.flatMap((change) =>
    calendarDeliveryRecipients(
      change,
      previousStates,
      previousRecipientRows,
    ).map((recipient) => {
      const purpose = agendaCommunicationPurpose(recipient.action);
      const template = agendaTemplates.find(
        (candidate) => candidate.purpose === purpose,
      );
      if (!template)
        throw new Error("Agenda communication template is missing");
      const variables = {
        eventName: event.name,
        sessionTitle: change.snapshot.title,
        recipientName: recipient.name,
      };
      return {
        id: crypto.randomUUID(),
        publicationId,
        agendaItemId: change.snapshot.agendaItemId,
        recipientKey: recipient.key,
        recipientUserId: recipient.userId,
        destination: recipient.destination,
        recipientName: recipient.name,
        action: recipient.action,
        calendarUid: change.uid,
        calendarSequence: change.sequence,
        subject: renderTemplate(template.subjectTemplate, variables),
        body: renderTemplate(template.bodyTemplate, variables),
        traceContext: currentTraceContext(),
        createdAt: now,
      };
    }),
  );
  const deliveryStatements = boundedStatements(deliveryValues, (values) =>
    database.insert(agendaDeliveryWork).values(values),
  );
  const finalizationStatement = database
    .update(agendaPublications)
    .set({ finalized: true })
    .where(
      and(
        eq(agendaPublications.id, publicationId),
        eq(agendaPublications.finalized, false),
      ),
    );
  try {
    await database.batch([
      publicationStatement,
      ...snapshotStatements,
      ...speakerStatements,
      ...calendarStateStatements,
      ...deliveryStatements,
      finalizationStatement,
    ]);
  } catch (error: unknown) {
    if (databaseErrorText(error).includes("stale_agenda_publication")) {
      return { ok: false, error: "agenda_changed" };
    }
    reportOperationalFailure(
      "agenda_publication_failed",
      {
        "event.id": event.id,
      },
      error,
    );
    return { ok: false, error: "persistence_failed" };
  }
  return {
    ok: true,
    value: { revision, deliveryWork: deliveryValues.length },
  };
}

async function loadWorkingAgenda(
  database: Database,
  event: {
    id: string;
    agendaId: string;
    startsOn: string;
    endsOn: string;
    timezone: string;
    agendaRevision: number;
  },
  includeEditorOptions = true,
) {
  const rows = await database
    .select({
      id: agendaItems.id,
      kind: agendaItems.kind,
      programItemId: agendaItems.programItemId,
      serviceScope: agendaItems.serviceScope,
      serviceTitle: agendaItems.serviceTitle,
      roomId: agendaItems.roomId,
      roomName: rooms.name,
      roomPosition: rooms.position,
      roomArchivedAt: rooms.archivedAt,
      startsAtLocal: agendaItems.startsAtLocal,
      endsAtLocal: agendaItems.endsAtLocal,
      canceledAt: agendaItems.canceledAt,
      revision: agendaItems.revision,
      submissionId: submissions.id,
      title: submissions.title,
      abstract: submissions.abstract,
      format: submissions.format,
      submissionStatus: submissions.status,
      decisionStatus: decisions.status,
      trackId: tracks.id,
      trackName: tracks.name,
      trackPosition: tracks.position,
      trackArchivedAt: tracks.archivedAt,
    })
    .from(agendaItems)
    .leftJoin(programItems, eq(programItems.id, agendaItems.programItemId))
    .leftJoin(submissions, eq(submissions.id, programItems.submissionId))
    .leftJoin(decisions, eq(decisions.submissionId, submissions.id))
    .leftJoin(tracks, eq(tracks.id, submissions.trackId))
    .leftJoin(rooms, eq(rooms.id, agendaItems.roomId))
    .where(
      and(
        eq(agendaItems.agendaId, event.agendaId),
        eq(agendaItems.placed, true),
      ),
    )
    .orderBy(asc(agendaItems.startsAtLocal), asc(rooms.position));
  const speakerRows =
    rows.length === 0
      ? []
      : await database
          .select({
            agendaItemId: agendaItems.id,
            id: submissionSpeakers.id,
            claimedUserId: submissionSpeakers.claimedUserId,
            claimedEmail: user.email,
            invitedEmail: submissionSpeakers.invitedEmail,
            invitedName: submissionSpeakers.invitedName,
            displayName: speakerProfiles.displayName,
            bio: speakerProfiles.bio,
            headshotUrl: speakerProfiles.headshotUrl,
            headshotStoredFileId: speakerProfiles.headshotStoredFileId,
            position: submissionSpeakers.position,
          })
          .from(agendaItems)
          .innerJoin(
            programItems,
            eq(programItems.id, agendaItems.programItemId),
          )
          .innerJoin(
            submissionSpeakers,
            eq(submissionSpeakers.submissionId, programItems.submissionId),
          )
          .leftJoin(
            speakerProfiles,
            eq(speakerProfiles.userId, submissionSpeakers.claimedUserId),
          )
          .leftJoin(user, eq(user.id, submissionSpeakers.claimedUserId))
          .where(
            and(
              eq(agendaItems.agendaId, event.agendaId),
              eq(agendaItems.placed, true),
              isNull(submissionSpeakers.removedAt),
            ),
          )
          .orderBy(asc(submissionSpeakers.position));
  const items = rows.map((row) => ({
    ...row,
    canceled: row.canceledAt !== null,
    speakers: speakerRows
      .filter((speaker) => speaker.agendaItemId === row.id)
      .map((speaker) => ({
        id: speaker.id,
        claimedUserId: speaker.claimedUserId,
        claimedEmail: speaker.claimedEmail,
        invitedEmail: speaker.invitedEmail,
        displayName: speaker.displayName ?? speaker.invitedName,
        bio: speaker.bio,
        headshotUrl: speakerHeadshotUrl(speaker),
        position: speaker.position,
      })),
    // Filled in below, once every item is loaded.
    problems: [] as AgendaItemProblem[],
    conflicts: [] as Array<"room" | "speaker">,
  }));
  const times = new Map(
    items.map((item) => [item.id, resolveAgendaTimes(item, event)]),
  );
  for (const item of items) {
    item.problems = publicationProblems(item, times.get(item.id));
  }
  deriveConflicts(items);

  const unplaced = includeEditorOptions
    ? await listUnplacedProgramItems(database, event.id)
    : [];
  const activeRooms = includeEditorOptions
    ? await database
        .select({ id: rooms.id, name: rooms.name, position: rooms.position })
        .from(rooms)
        .where(and(eq(rooms.eventId, event.id), isNull(rooms.archivedAt)))
        .orderBy(asc(rooms.position))
    : [];
  const referencedArchivedRooms = rows.flatMap((row) =>
    row.roomId && row.roomName && row.roomArchivedAt
      ? [
          {
            id: row.roomId,
            name: row.roomName,
            position: row.roomPosition ?? Number.MAX_SAFE_INTEGER,
            archived: true,
          },
        ]
      : [],
  );
  const agendaRooms = [
    ...activeRooms.map((room) => ({ ...room, archived: false })),
    ...referencedArchivedRooms.filter(
      (room, index, all) =>
        all.findIndex((candidate) => candidate.id === room.id) === index,
    ),
  ].sort((left, right) => left.position - right.position);
  return {
    working: {
      revision: event.agendaRevision,
      timezone: event.timezone,
      startsOn: event.startsOn,
      endsOn: event.endsOn,
      rooms: agendaRooms,
      unplacedProgramItems: unplaced,
      items,
    },
    times,
  };
}

function listUnplacedProgramItems(database: Database, eventId: string) {
  return database
    .select({
      id: programItems.id,
      title: submissions.title,
      format: submissions.format,
      track: tracks.name,
      unplacedRevision: sql<number>`coalesce(${agendaItems.revision}, 0)`,
    })
    .from(programItems)
    .innerJoin(submissions, eq(submissions.id, programItems.submissionId))
    .innerJoin(decisions, eq(decisions.submissionId, submissions.id))
    .innerJoin(tracks, eq(tracks.id, submissions.trackId))
    .leftJoin(agendaItems, eq(agendaItems.programItemId, programItems.id))
    .where(
      and(
        eq(programItems.eventId, eventId),
        eq(submissions.status, "active"),
        eq(decisions.status, "accepted"),
        or(isNull(agendaItems.id), eq(agendaItems.placed, false)),
      ),
    )
    .orderBy(asc(submissions.title));
}

function snapshotItem(
  item: WorkingItem,
  times: AgendaTimesResolution | undefined,
) {
  if (!times?.ok) throw new Error("Validated agenda time is missing.");
  return {
    id: crypto.randomUUID(),
    agendaItemId: item.id,
    kind: item.kind,
    programItemId: item.programItemId,
    title:
      item.kind === "program" ? (item.title ?? "") : (item.serviceTitle ?? ""),
    abstract: item.kind === "program" ? item.abstract : null,
    format: item.kind === "program" ? item.format : null,
    trackId: item.kind === "program" ? item.trackId : null,
    trackName: item.kind === "program" ? item.trackName : null,
    trackPosition: item.kind === "program" ? item.trackPosition : null,
    roomId: item.roomId,
    roomName: item.roomName,
    roomPosition: item.roomPosition,
    startsAt: times.startsAt,
    endsAt: times.endsAt,
    canceled: item.canceled,
    speakers: item.kind === "program" ? item.speakers : [],
  };
}

type CalendarRecipient = {
  key: string;
  userId: string | null;
  destination: string;
  name: string;
};

function snapshotRecipients(
  snapshot: ReturnType<typeof snapshotItem>,
): CalendarRecipient[] {
  return [
    ...new Map(
      snapshot.speakers.map((speaker) => {
        const key = speaker.claimedUserId ?? `speaker:${speaker.id}`;
        const destination = (
          speaker.claimedEmail ?? speaker.invitedEmail
        ).toLowerCase();
        return [
          key,
          {
            key,
            userId: speaker.claimedUserId,
            destination,
            name: speaker.displayName,
          },
        ] as const;
      }),
    ).values(),
  ].sort(
    (left, right) =>
      left.key.localeCompare(right.key) ||
      left.destination.localeCompare(right.destination),
  );
}

function calendarDeliveryRecipients(
  change: {
    snapshot: ReturnType<typeof snapshotItem>;
    recipients: CalendarRecipient[];
    action: "publish" | "update" | "cancel" | "restore";
  },
  previousStates: Array<{ agendaItemId: string; sequence: number }>,
  previousRows: Array<{
    agendaItemId: string;
    recipientKey: string | null;
    recipientUserId: string | null;
    destination: string | null;
    recipientName: string | null;
    action: "publish" | "update" | "cancel" | "restore";
    sequence: number;
  }>,
) {
  const previousSequence = previousStates.find(
    (state) => state.agendaItemId === change.snapshot.agendaItemId,
  )?.sequence;
  const previous = previousRows.flatMap((row) =>
    row.agendaItemId === change.snapshot.agendaItemId &&
    row.sequence === previousSequence &&
    row.action !== "cancel" &&
    row.recipientKey &&
    row.destination &&
    row.recipientName
      ? [
          {
            key: row.recipientKey,
            userId: row.recipientUserId,
            destination: row.destination,
            name: row.recipientName,
          },
        ]
      : [],
  );
  if (change.action === "cancel") {
    return deduplicateCalendarRecipients([
      ...previous,
      ...change.recipients,
    ]).map((recipient) => ({ ...recipient, action: "cancel" as const }));
  }
  const removed = previous.filter(
    (recipient) =>
      !change.recipients.some(
        (current) => current.destination === recipient.destination,
      ),
  );
  return [
    ...change.recipients.map((recipient) => ({
      ...recipient,
      action: change.action,
    })),
    ...removed.map((recipient) => ({
      ...recipient,
      action: "cancel" as const,
    })),
  ];
}

function deduplicateCalendarRecipients(
  recipients: CalendarRecipient[],
): CalendarRecipient[] {
  return [
    ...new Map(
      recipients.map((recipient) => [
        `${recipient.key}\0${recipient.destination}`,
        recipient,
      ]),
    ).values(),
  ];
}

function agendaCommunicationPurpose(
  action: "publish" | "update" | "cancel" | "restore",
): CommunicationPurpose {
  if (action === "publish") return "agenda_invitation";
  if (action === "cancel") return "agenda_cancellation";
  return "agenda_update";
}

function agendaItemPersistenceError(error: unknown): AgendaWriteError {
  const message = databaseErrorText(error);
  if (message.includes("UNIQUE constraint failed")) {
    return "program_item_unavailable";
  }
  if (message.includes("invalid_agenda_item_scope")) {
    return "invalid_agenda_item";
  }
  return "persistence_failed";
}
