import {
  and,
  eq,
  exists,
  inArray,
  isNull,
  notExists,
  notInArray,
  sql,
  type SQL,
} from "drizzle-orm";

import type { UserId } from "../../shared/events";
import {
  NO_SAVED_REVIEW,
  type DecisionPublicationInput,
  type QueueDecisionInput,
  type ReopenReviewRoundInput,
  type ReviewerAssignmentId,
  type RevokeAssignmentInput,
  type SaveReviewInput,
} from "../../shared/reviews";
import type { SubmissionId } from "../../shared/submissions";
import {
  communicationInsertStatements,
  prepareCommunication,
  type CommunicationRecipient,
} from "../communications/repository";
import { boundedStatements } from "../database/bounded-statements";
import type { Database } from "../database/client";
import { databaseErrorText } from "../database/errors";
import {
  countedReviews,
  reviewAuditEvents,
  reviewHistoryEvents,
} from "../database/review-records";
import {
  communications,
  decisionPublicationItems,
  decisionPublications,
  decisions,
  eventRoles,
  events,
  programItems,
  reviewerAssignments,
  reviewRounds,
  reviews,
  submissions,
  submissionSpeakerInvitations,
  submissionSpeakers,
  user,
} from "../database/schema";
import { findEventForOrganizer } from "../events/repository";

import { refusedWrite, type ReviewWriteError } from "./errors";
import {
  findOpenOrLatestReviewRound,
  isAuthor,
  isCounted,
  submissionIdsForCfp,
} from "./review-state";

type ReviewWriteResult<T> =
  { ok: true; value: T } | { ok: false; error: ReviewWriteError };

export async function assignReviewer(
  database: Database,
  actorUserId: UserId,
  slug: string,
  submissionId: SubmissionId,
  reviewerUserId: UserId,
): Promise<ReviewWriteResult<{ id: ReviewerAssignmentId }>> {
  const event = await findEventForOrganizer(database, actorUserId, slug);
  if (!event) return { ok: false, error: "not_found" };
  const [target] = await database
    .select({ roundId: reviewRounds.id })
    .from(submissions)
    .innerJoin(reviewRounds, eq(reviewRounds.cfpId, submissions.cfpId))
    .where(
      and(
        eq(submissions.id, submissionId),
        eq(submissions.eventId, event.id),
        eq(submissions.status, "active"),
        inArray(reviewRounds.status, ["draft", "open"]),
      ),
    )
    .limit(1);
  if (!target) return { ok: false, error: "invalid_assignment" };
  const [reviewerRole] = await database
    .select({ id: eventRoles.id })
    .from(eventRoles)
    .where(
      and(
        eq(eventRoles.eventId, event.id),
        eq(eventRoles.userId, reviewerUserId),
        eq(eventRoles.role, "reviewer"),
        isNull(eventRoles.revokedAt),
      ),
    )
    .limit(1);
  if (!reviewerRole) return { ok: false, error: "invalid_assignment" };
  const existing = await findActiveAssignment(
    database,
    target.roundId,
    submissionId,
    reviewerUserId,
  );
  if (existing?.author === 1) return { ok: false, error: "reviewer_is_author" };
  if (existing) {
    return {
      ok: true,
      value: { id: existing.id },
    };
  }

  const id = crypto.randomUUID() as ReviewerAssignmentId;
  try {
    await database.insert(reviewerAssignments).values({
      id,
      eventId: event.id,
      reviewRoundId: target.roundId,
      submissionId,
      reviewerUserId,
      assignedByUserId: actorUserId,
      createdAt: new Date(),
    });
  } catch (error: unknown) {
    if (!databaseErrorText(error).includes("UNIQUE constraint failed")) {
      return refusedWrite(error, [
        ["reviewer_is_author", "reviewer_is_author"],
        ["invalid_reviewer_assignment", "invalid_assignment"],
      ]);
    }
    const raced = await findActiveAssignment(
      database,
      target.roundId,
      submissionId,
      reviewerUserId,
    );
    return raced
      ? { ok: true, value: { id: raced.id } }
      : { ok: false, error: "persistence_failed" };
  }
  return { ok: true, value: { id } };
}

async function findActiveAssignment(
  database: Database,
  reviewRoundId: string,
  submissionId: SubmissionId,
  reviewerUserId: UserId,
) {
  const [assignment] = await database
    .select({
      id: reviewerAssignments.id,
      author: isAuthor(database).as("author"),
    })
    .from(reviewerAssignments)
    .where(
      and(
        eq(reviewerAssignments.reviewRoundId, reviewRoundId),
        eq(reviewerAssignments.submissionId, submissionId),
        eq(reviewerAssignments.reviewerUserId, reviewerUserId),
        isNull(reviewerAssignments.revokedAt),
      ),
    )
    .limit(1);
  if (!assignment) return undefined;
  // Only assignReviewer stores assignments, under the ids it issues.
  const id = assignment.id as ReviewerAssignmentId;
  return { id, author: assignment.author };
}

export async function revokeReviewerAssignment(
  database: Database,
  actorUserId: UserId,
  { slug, assignmentId, expectedRevision }: RevokeAssignmentInput,
): Promise<ReviewWriteResult<{ revoked: true }>> {
  const event = await findEventForOrganizer(database, actorUserId, slug);
  if (!event) return { ok: false, error: "not_found" };
  const [assignment] = await database
    .select({ roundStatus: reviewRounds.status })
    .from(reviewerAssignments)
    .innerJoin(
      reviewRounds,
      eq(reviewRounds.id, reviewerAssignments.reviewRoundId),
    )
    .where(
      and(
        eq(reviewerAssignments.id, assignmentId),
        eq(reviewerAssignments.eventId, event.id),
        isNull(reviewerAssignments.revokedAt),
      ),
    )
    .limit(1);
  if (!assignment) return { ok: false, error: "not_found" };
  if (assignment.roundStatus === "closed") {
    return { ok: false, error: "round_not_open" };
  }
  const result = await database
    .update(reviewerAssignments)
    .set({ revokedAt: new Date(), revokedByUserId: actorUserId })
    .where(
      and(
        eq(reviewerAssignments.id, assignmentId),
        eq(reviewerAssignments.eventId, event.id),
        isNull(reviewerAssignments.revokedAt),
        inArray(
          reviewerAssignments.reviewRoundId,
          database
            .select({ id: reviewRounds.id })
            .from(reviewRounds)
            .where(inArray(reviewRounds.status, ["draft", "open"])),
        ),
        sql`COALESCE((SELECT ${reviews.revision} FROM ${reviews} WHERE ${reviews.assignmentId} = ${assignmentId}), ${NO_SAVED_REVIEW}) = ${expectedRevision}`,
      ),
    );
  if (result.meta.changes > 0) {
    return { ok: true, value: { revoked: true } };
  }
  const [latest] = await database
    .select({
      status: reviewRounds.status,
      revokedAt: reviewerAssignments.revokedAt,
    })
    .from(reviewRounds)
    .innerJoin(
      reviewerAssignments,
      eq(reviewerAssignments.reviewRoundId, reviewRounds.id),
    )
    .where(eq(reviewerAssignments.id, assignmentId))
    .limit(1);
  if (latest?.status === "closed") {
    return { ok: false, error: "round_not_open" };
  }
  return {
    ok: false,
    error: latest?.revokedAt === null ? "stale_revocation" : "not_found",
  };
}

export async function saveReview(
  database: Database,
  reviewerUserId: UserId,
  input: SaveReviewInput,
): Promise<ReviewWriteResult<{ revision: number }>> {
  const [assignment] = await database
    .select({
      id: reviewerAssignments.id,
      roundStatus: reviewRounds.status,
      submissionStatus: submissions.status,
    })
    .from(reviewerAssignments)
    .innerJoin(
      reviewRounds,
      eq(reviewRounds.id, reviewerAssignments.reviewRoundId),
    )
    .innerJoin(
      submissions,
      eq(submissions.id, reviewerAssignments.submissionId),
    )
    .where(
      and(
        eq(reviewerAssignments.id, input.assignmentId),
        eq(reviewerAssignments.reviewerUserId, reviewerUserId),
        isNull(reviewerAssignments.revokedAt),
      ),
    )
    .limit(1);
  if (!assignment) return { ok: false, error: "not_found" };
  if (assignment.roundStatus !== "open") {
    return { ok: false, error: "round_not_open" };
  }
  if (assignment.submissionStatus !== "active") {
    return { ok: false, error: "submission_closed" };
  }
  const now = new Date();
  const content = {
    score: input.score,
    comment: input.comment,
    submissionRevision: input.expectedSubmissionRevision,
    updatedAt: now,
  };
  const revision = input.expectedRevision + 1;
  try {
    const result =
      input.expectedRevision === NO_SAVED_REVIEW
        ? await database
            .insert(reviews)
            .values({
              ...content,
              id: crypto.randomUUID(),
              assignmentId: input.assignmentId,
              revision,
              createdAt: now,
            })
            .onConflictDoNothing({ target: reviews.assignmentId })
        : await database
            .update(reviews)
            .set({ ...content, revision })
            .where(
              and(
                eq(reviews.assignmentId, input.assignmentId),
                eq(reviews.revision, input.expectedRevision),
              ),
            );
    if (result.meta.changes === 0) return { ok: false, error: "stale_review" };
  } catch (error: unknown) {
    return refusedWrite(error, [
      ["review_round_not_open", "round_not_open"],
      ["reviewer_is_author", "reviewer_is_author"],
      ["stale_review_submission", "stale_review_submission"],
    ]);
  }
  return { ok: true, value: { revision } };
}

export async function openReviewRound(
  database: Database,
  actorUserId: UserId,
  slug: string,
): Promise<ReviewWriteResult<{ opened: true }>> {
  const event = await findEventForOrganizer(database, actorUserId, slug);
  if (!event) return { ok: false, error: "not_found" };
  const round = await findOpenOrLatestReviewRound(database, event.id);
  if (!round || round.status !== "draft") {
    return { ok: false, error: "round_not_open" };
  }
  const now = new Date();
  const result = await database
    .update(reviewRounds)
    .set({ status: "open", openedAt: now, closedAt: null, updatedAt: now })
    .where(
      and(eq(reviewRounds.id, round.id), eq(reviewRounds.status, "draft")),
    );
  return result.meta.changes > 0
    ? { ok: true, value: { opened: true } }
    : { ok: false, error: "round_not_open" };
}

export async function closeReviewRound(
  database: Database,
  actorUserId: UserId,
  slug: string,
  allowMissingReviews: boolean,
): Promise<ReviewWriteResult<{ closed: true }>> {
  const event = await findEventForOrganizer(database, actorUserId, slug);
  if (!event) return { ok: false, error: "not_found" };
  const round = await findOpenOrLatestReviewRound(database, event.id);
  if (!round || round.status !== "open") {
    return { ok: false, error: "round_not_open" };
  }
  const incompleteAssignments = database
    .select({ id: reviewerAssignments.id })
    .from(reviewerAssignments)
    .innerJoin(
      submissions,
      eq(submissions.id, reviewerAssignments.submissionId),
    )
    .where(
      and(
        eq(reviewerAssignments.reviewRoundId, round.id),
        isNull(reviewerAssignments.revokedAt),
        sql`NOT ${isCounted(database)}`,
        sql`NOT ${isAuthor(database)}`,
        eq(submissions.status, "active"),
      ),
    );
  const now = new Date();
  const result = await database
    .update(reviewRounds)
    .set({ status: "closed", closedAt: now, updatedAt: now })
    .where(
      and(
        eq(reviewRounds.id, round.id),
        eq(reviewRounds.status, "open"),
        allowMissingReviews ? undefined : notExists(incompleteAssignments),
      ),
    );
  if (result.meta.changes > 0) {
    return { ok: true, value: { closed: true } };
  }
  if (!allowMissingReviews) {
    const [incomplete] = await incompleteAssignments.limit(1);
    if (incomplete) return { ok: false, error: "round_incomplete" };
  }
  return { ok: false, error: "round_not_open" };
}

export async function reopenReviewRound(
  database: Database,
  actorUserId: UserId,
  { slug, explainedOutcomes }: ReopenReviewRoundInput,
): Promise<ReviewWriteResult<{ reopened: true }>> {
  const event = await findEventForOrganizer(database, actorUserId, slug);
  if (!event) return { ok: false, error: "not_found" };
  const round = await findOpenOrLatestReviewRound(database, event.id);
  if (!round || round.status !== "closed") {
    return { ok: false, error: "round_not_closed" };
  }
  const now = new Date();
  const queuedInRound = and(
    inArray(decisions.status, ["accept_queued", "decline_queued"]),
    inArray(decisions.submissionId, submissionIdsForCfp(database, round.cfpId)),
  );
  const reopenedHere = exists(
    database
      .select({ id: reviewRounds.id })
      .from(reviewRounds)
      .where(
        and(
          eq(reviewRounds.id, round.id),
          eq(reviewRounds.status, "open"),
          eq(reviewRounds.updatedAt, now),
        ),
      ),
  );
  try {
    const [roundResult] = await database.batch([
      database
        .update(reviewRounds)
        .set({ status: "open", closedAt: null, updatedAt: now })
        .where(
          and(
            eq(reviewRounds.id, round.id),
            eq(reviewRounds.status, "closed"),
            notExists(
              unexplainedOutcomes(database, queuedInRound, explainedOutcomes),
            ),
          ),
        ),
      recordClearedOutcomes(
        database,
        { eventId: event.id, actorUserId, now },
        and(queuedInRound, reopenedHere),
      ),
      database
        .update(decisions)
        .set({
          status: "pending",
          revision: sql`${decisions.revision} + 1`,
          updatedAt: now,
        })
        .where(and(queuedInRound, reopenedHere)),
    ]);
    if (roundResult.meta.changes === 0) {
      const [latest] = await database
        .select({ status: reviewRounds.status })
        .from(reviewRounds)
        .where(eq(reviewRounds.id, round.id))
        .limit(1);
      return {
        ok: false,
        error:
          latest?.status === "closed" ? "stale_reopen" : "round_not_closed",
      };
    }
  } catch (error: unknown) {
    return refusedWrite(error, [
      ["published_outcome_exists", "published_outcome_exists"],
    ]);
  }
  return { ok: true, value: { reopened: true } };
}

function unexplainedOutcomes(
  database: Database,
  queuedInRound: SQL | undefined,
  explained: ReopenReviewRoundInput["explainedOutcomes"],
) {
  return database
    .select({ id: decisions.id })
    .from(decisions)
    .where(
      and(
        queuedInRound,
        // One JSON parameter keeps any number of outcomes inside D1's 100-parameter limit.
        sql`NOT EXISTS (
          SELECT 1 FROM json_each(${JSON.stringify(explained)}) AS explained
          WHERE explained.value ->> '$.submissionId' = ${decisions.submissionId}
            AND explained.value ->> '$.revision' = ${decisions.revision}
        )`,
      ),
    );
}

function recordClearedOutcomes(
  database: Database,
  reopening: { eventId: string; actorUserId: UserId; now: Date },
  cleared: SQL | undefined,
) {
  return database.insert(reviewHistoryEvents).select(
    database
      .select({
        id: sql<string>`lower(hex(randomblob(16)))`.as("id"),
        eventId: sql<string>`${reopening.eventId}`.as("event_id"),
        submissionId: decisions.submissionId,
        actorUserId: sql<string>`${reopening.actorUserId}`.as("actor_user_id"),
        action: sql<"outcome_cleared">`'outcome_cleared'`.as("action"),
        detailJson:
          sql<string>`json_object('status', ${decisions.status}, 'revision', ${decisions.revision}, 'submissionRevision', ${decisions.submissionRevision})`.as(
            "detail_json",
          ),
        createdAt: sql<Date>`${reopening.now.getTime()}`.as("created_at"),
      })
      .from(decisions)
      .where(cleared),
  );
}

export async function queueDecision(
  database: Database,
  actorUserId: UserId,
  input: QueueDecisionInput,
): Promise<ReviewWriteResult<{ queued: true }>> {
  const { submissionId, status } = input;
  const event = await findEventForOrganizer(database, actorUserId, input.slug);
  if (!event) return { ok: false, error: "not_found" };
  const round = await findOpenOrLatestReviewRound(database, event.id);
  if (!round) return { ok: false, error: "not_found" };
  const result = await database
    .update(decisions)
    .set({
      status,
      revision: sql`${decisions.revision} + 1`,
      submissionRevision: input.expectedSubmissionRevision,
      updatedAt: new Date(),
    })
    .where(
      and(
        eq(decisions.submissionId, submissionId),
        eq(decisions.revision, input.expectedRevision),
        notInArray(decisions.status, ["accepted", "declined"]),
        inArray(
          decisions.submissionId,
          database
            .select({ id: submissions.id })
            .from(submissions)
            .where(
              and(
                eq(submissions.id, submissionId),
                eq(submissions.eventId, event.id),
                eq(submissions.cfpId, round.cfpId),
                eq(submissions.status, "active"),
                eq(submissions.revision, input.expectedSubmissionRevision),
              ),
            ),
        ),
      ),
    );
  if (result.meta.changes > 0) return { ok: true, value: { queued: true } };
  const [latest] = await database
    .select({ id: decisions.id })
    .from(decisions)
    .innerJoin(submissions, eq(submissions.id, decisions.submissionId))
    .where(
      and(
        eq(submissions.id, submissionId),
        eq(submissions.eventId, event.id),
        eq(submissions.cfpId, round.cfpId),
        eq(submissions.status, "active"),
        notInArray(decisions.status, ["accepted", "declined"]),
      ),
    )
    .limit(1);
  return { ok: false, error: latest ? "stale_outcome" : "submission_closed" };
}

/** Joins each selection to its stored row, or nothing when a proposal version has moved. */
function resolveSelections<
  Row extends { submissionId: string; submissionRevision: number },
>(selections: DecisionPublicationInput["selections"], rows: Row[]) {
  const resolved = selections.flatMap((selection) => {
    const row = rows.find(
      ({ submissionId, submissionRevision }) =>
        submissionId === selection.submissionId &&
        submissionRevision === selection.expectedSubmissionRevision,
    );
    return row
      ? [
          {
            ...selection,
            ...row,
            publicationItemId: crypto.randomUUID(),
            outcome:
              selection.expectedStatus === "accept_queued"
                ? ("accepted" as const)
                : ("declined" as const),
          },
        ]
      : [];
  });
  return resolved.length === selections.length ? resolved : undefined;
}

export async function publishDecisions(
  database: Database,
  actorUserId: UserId,
  input: DecisionPublicationInput,
): Promise<ReviewWriteResult<{ published: number }>> {
  const event = await findEventForOrganizer(database, actorUserId, input.slug);
  if (!event) return { ok: false, error: "not_found" };
  const round = await findOpenOrLatestReviewRound(database, event.id);
  if (!round || round.status !== "closed") {
    return { ok: false, error: "round_not_closed" };
  }
  const selectedRows = await database
    .select({
      decisionId: decisions.id,
      submissionId: submissions.id,
      submissionRevision: submissions.revision,
      ownerUserId: submissions.ownerUserId,
      ownerEmail: user.email,
      ownerName: user.name,
      eventName: events.name,
      submissionTitle: submissions.title,
    })
    .from(decisions)
    .innerJoin(submissions, eq(submissions.id, decisions.submissionId))
    .innerJoin(user, eq(user.id, submissions.ownerUserId))
    .innerJoin(events, eq(events.id, submissions.eventId))
    .where(
      and(
        // One JSON parameter carries every id, whatever the selection's size.
        sql`${submissions.id} IN (SELECT value FROM json_each(${JSON.stringify(input.selections.map(({ submissionId }) => submissionId))}))`,
        eq(submissions.eventId, event.id),
        eq(submissions.cfpId, round.cfpId),
      ),
    );
  const selections = resolveSelections(input.selections, selectedRows);
  if (!selections) return { ok: false, error: "stale_queue" };

  const publicationId = crypto.randomUUID();
  const now = new Date();
  let communicationRecords: Awaited<
    ReturnType<typeof prepareDecisionCommunicationRecords>
  >;
  try {
    communicationRecords = await prepareDecisionCommunicationRecords(
      database,
      event.id,
      selections.map((selection) => ({
        publicationItemId: selection.publicationItemId,
        actorUserId,
        outcome: selection.outcome,
        submissionId: selection.submissionId,
        ownerUserId: selection.ownerUserId,
        ownerEmail: selection.ownerEmail,
        ownerName: selection.ownerName,
        eventName: selection.eventName,
        submissionTitle: selection.submissionTitle,
      })),
      now,
    );
  } catch {
    return { ok: false, error: "persistence_failed" };
  }
  try {
    await database.batch([
      database.insert(decisionPublications).values({
        id: publicationId,
        eventId: event.id,
        reviewRoundId: round.id,
        publishedByUserId: actorUserId,
        createdAt: now,
      }),
      ...boundedStatements(selections, (rows) =>
        database.insert(decisionPublicationItems).values(
          rows.map((selection) => ({
            id: selection.publicationItemId,
            publicationId,
            decisionId: selection.decisionId,
            outcome: selection.outcome,
            expectedRevision: selection.expectedRevision,
            submissionRevision: selection.expectedSubmissionRevision,
            countedReviews: sql`(SELECT COUNT(*) FROM ${countedReviews} WHERE submission_id = ${selection.submissionId})`,
            averageScore: sql`(SELECT AVG(score) FROM ${countedReviews} WHERE submission_id = ${selection.submissionId})`,
          })),
        ),
      ),
      ...selections.map((selection) =>
        database
          .update(decisions)
          .set({
            status: selection.outcome,
            revision: sql`${decisions.revision} + 1`,
            updatedAt: now,
          })
          .where(
            and(
              eq(decisions.id, selection.decisionId),
              eq(decisions.status, selection.expectedStatus),
              eq(decisions.revision, selection.expectedRevision),
            ),
          ),
      ),
      ...selections.flatMap((selection) =>
        selection.outcome === "accepted"
          ? [
              database.insert(programItems).values({
                id: crypto.randomUUID(),
                eventId: event.id,
                submissionId: selection.submissionId,
                createdAt: now,
              }),
            ]
          : [],
      ),
      ...communicationRecords.flatMap((record) =>
        record.communications.flatMap((communication) =>
          communicationInsertStatements(database, communication),
        ),
      ),
      ...communicationRecords.map((record) =>
        database.insert(reviewAuditEvents).values({
          id: crypto.randomUUID(),
          eventId: event.id,
          actorUserId: record.source.actorUserId,
          publicationItemId: record.source.publicationItemId,
          action: `decision_${record.source.outcome}`,
          createdAt: now,
        }),
      ),
    ]);
  } catch (error: unknown) {
    return refusedWrite(error, [
      ["stale_decision_publication", "stale_queue"],
      ["UNIQUE constraint failed", "stale_queue"],
    ]);
  }
  return { ok: true, value: { published: selections.length } };
}

export async function retryDecisionCommunicationsAndAuditEvents(
  database: Database,
  actorUserId: UserId,
  slug: string,
): Promise<ReviewWriteResult<{ recorded: number }>> {
  const event = await findEventForOrganizer(database, actorUserId, slug);
  if (!event) return { ok: false, error: "not_found" };
  try {
    const recorded = await recordDecisionCommunicationsAndAuditEvents(
      database,
      event.id,
    );
    return { ok: true, value: { recorded } };
  } catch {
    return { ok: false, error: "persistence_failed" };
  }
}

export async function repairDecisionCommunicationRecords(
  database: Database,
): Promise<number> {
  const eventRows = await database
    .selectDistinct({ eventId: decisionPublications.eventId })
    .from(decisionPublications)
    .innerJoin(
      decisionPublicationItems,
      eq(decisionPublicationItems.publicationId, decisionPublications.id),
    )
    .leftJoin(
      reviewAuditEvents,
      eq(reviewAuditEvents.publicationItemId, decisionPublicationItems.id),
    )
    .where(isNull(reviewAuditEvents.id));
  let recorded = 0;
  for (const row of eventRows) {
    recorded += await recordDecisionCommunicationsAndAuditEvents(
      database,
      row.eventId,
    );
  }
  return recorded;
}

async function recordDecisionCommunicationsAndAuditEvents(
  database: Database,
  eventId: string,
  publicationId?: string,
): Promise<number> {
  const rows = await database
    .select({
      publicationItemId: decisionPublicationItems.id,
      actorUserId: decisionPublications.publishedByUserId,
      outcome: decisionPublicationItems.outcome,
      submissionId: submissions.id,
      ownerUserId: submissions.ownerUserId,
      ownerEmail: user.email,
      ownerName: user.name,
      eventName: events.name,
      submissionTitle: submissions.title,
    })
    .from(decisionPublicationItems)
    .innerJoin(
      decisionPublications,
      eq(decisionPublications.id, decisionPublicationItems.publicationId),
    )
    .innerJoin(decisions, eq(decisions.id, decisionPublicationItems.decisionId))
    .innerJoin(submissions, eq(submissions.id, decisions.submissionId))
    .innerJoin(user, eq(user.id, submissions.ownerUserId))
    .innerJoin(events, eq(events.id, submissions.eventId))
    .where(
      and(
        eq(decisionPublications.eventId, eventId),
        publicationId ? eq(decisionPublications.id, publicationId) : undefined,
      ),
    );
  const now = new Date();
  const records = await prepareDecisionCommunicationRecords(
    database,
    eventId,
    rows,
    now,
  );
  for (const record of records) {
    await database.batch([
      database
        .insert(reviewAuditEvents)
        .values({
          id: crypto.randomUUID(),
          eventId,
          actorUserId: record.source.actorUserId,
          publicationItemId: record.source.publicationItemId,
          action: `decision_${record.source.outcome}`,
          createdAt: now,
        })
        .onConflictDoNothing(),
      ...record.communications.flatMap((communication) =>
        communicationInsertStatements(database, communication),
      ),
    ]);
  }
  return rows.length;
}

type DecisionCommunicationSource = {
  publicationItemId: string;
  actorUserId: string;
  outcome: "accepted" | "declined";
  submissionId: string;
  ownerUserId: string;
  ownerEmail: string;
  ownerName: string;
  eventName: string;
  submissionTitle: string;
};

async function prepareDecisionCommunicationRecords(
  database: Database,
  eventId: string,
  rows: DecisionCommunicationSource[],
  now: Date,
) {
  return Promise.all(
    rows.map(async (row) => {
      const speakerRows = await database
        .select({
          id: submissionSpeakers.id,
          invitationId: submissionSpeakerInvitations.id,
          claimed: { id: user.id, email: user.email, name: user.name },
          invitedEmail: submissionSpeakers.invitedEmail,
          invitedName: submissionSpeakers.invitedName,
        })
        .from(submissionSpeakers)
        .leftJoin(user, eq(user.id, submissionSpeakers.claimedUserId))
        .leftJoin(
          submissionSpeakerInvitations,
          and(
            eq(
              submissionSpeakerInvitations.submissionSpeakerId,
              submissionSpeakers.id,
            ),
            eq(submissionSpeakerInvitations.status, "pending"),
          ),
        )
        .where(
          and(
            eq(submissionSpeakers.submissionId, row.submissionId),
            isNull(submissionSpeakers.removedAt),
          ),
        );
      const recipients = new Map<string, CommunicationRecipient>([
        [
          `user:${row.ownerUserId}`,
          {
            key: `user:${row.ownerUserId}`,
            userId: row.ownerUserId,
            invitationId: null,
            destination: row.ownerEmail,
            name: row.ownerName,
          },
        ] as const,
      ]);
      for (const speaker of speakerRows) {
        const { claimed } = speaker;
        const recipient = claimed
          ? {
              key: `user:${claimed.id}`,
              userId: claimed.id,
              invitationId: null,
              destination: claimed.email,
              name: claimed.name,
            }
          : speaker.invitationId
            ? {
                key: `invitation:${speaker.invitationId}`,
                userId: null,
                invitationId: speaker.invitationId,
                destination: speaker.invitedEmail,
                name: speaker.invitedName,
              }
            : {
                key: `speaker:${speaker.id}`,
                userId: null,
                invitationId: null,
                destination: speaker.invitedEmail,
                name: speaker.invitedName,
              };
        recipients.set(recipient.key, recipient);
      }
      const purpose =
        row.outcome === "accepted" ? "decision_acceptance" : "decision_decline";
      const existing = await database
        .select({ recipientKey: communications.recipientKey })
        .from(communications)
        .where(
          and(
            eq(communications.submissionId, row.submissionId),
            eq(communications.purpose, purpose),
          ),
        );
      const existingKeys = new Set(
        existing.map((message) => message.recipientKey),
      );
      const prepared = await Promise.all(
        [...recipients.values()]
          .filter((recipient) => !existingKeys.has(recipient.key))
          .map((recipient) =>
            prepareCommunication(database, {
              eventId,
              submissionId: row.submissionId,
              purpose,
              recipient,
              variables: {
                eventName: row.eventName,
                submissionTitle: row.submissionTitle,
                recipientName: recipient.name,
              },
              context: { publicationItemId: row.publicationItemId },
              now,
            }),
          ),
      );
      return { source: row, communications: prepared };
    }),
  );
}
