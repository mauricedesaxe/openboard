import { and, count, eq, exists, isNull, notInArray } from "drizzle-orm";

import type { RevokeEventRoleInput } from "../../shared/event-team";
import type { UserId } from "../../shared/events";
import type { Database } from "../database/client";
import { countedReviews } from "../database/review-records";
import {
  decisions,
  eventRoles,
  events,
  reviewerAssignments,
} from "../database/schema";

// Published outcomes keep their recorded averages, so revoking takes nothing from them.
function unpublishedAssignments(eventId: string) {
  return and(
    eq(reviewerAssignments.eventId, eventId),
    isNull(reviewerAssignments.revokedAt),
    notInArray(decisions.status, ["accepted", "declined"]),
  );
}

export async function listReviewerImpacts(database: Database, eventId: string) {
  return database
    .select({
      userId: reviewerAssignments.reviewerUserId,
      assignments: count(reviewerAssignments.id),
      scores: count(countedReviews.assignmentId),
    })
    .from(reviewerAssignments)
    .innerJoin(
      decisions,
      eq(decisions.submissionId, reviewerAssignments.submissionId),
    )
    .leftJoin(
      countedReviews,
      eq(countedReviews.assignmentId, reviewerAssignments.id),
    )
    .where(unpublishedAssignments(eventId))
    .groupBy(reviewerAssignments.reviewerUserId);
}

export type RevokeEventRoleResult =
  { ok: true } | { ok: false; error: "not_found" | "stale_revocation" };

export async function revokeEventRole(
  database: Database,
  ownerUserId: UserId,
  { slug, roleId, explainedImpact }: RevokeEventRoleInput,
): Promise<RevokeEventRoleResult> {
  const [role] = await database
    .select({
      id: eventRoles.id,
      eventId: eventRoles.eventId,
      userId: eventRoles.userId,
      role: eventRoles.role,
      ownerUserId: events.ownerUserId,
    })
    .from(eventRoles)
    .innerJoin(events, eq(events.id, eventRoles.eventId))
    .where(
      and(
        eq(eventRoles.id, roleId),
        eq(events.slug, slug),
        eq(events.ownerUserId, ownerUserId),
        isNull(eventRoles.revokedAt),
      ),
    )
    .limit(1);
  if (!role || role.userId === role.ownerUserId) {
    return { ok: false, error: "not_found" };
  }

  if (role.role === "organizer") {
    const revoked = await database
      .update(eventRoles)
      .set({ revokedAt: new Date(), revokedByUserId: ownerUserId })
      .where(and(eq(eventRoles.id, role.id), isNull(eventRoles.revokedAt)));
    return revoked.meta.changes > 0
      ? { ok: true }
      : { ok: false, error: "not_found" };
  }
  return revokeReviewerRole(database, ownerUserId, role, explainedImpact);
}

// The role and its assignments end together, and only with the impact the owner saw.
async function revokeReviewerRole(
  database: Database,
  ownerUserId: UserId,
  role: { id: string; eventId: string; userId: string },
  explainedImpact: RevokeEventRoleInput["explainedImpact"],
): Promise<RevokeEventRoleResult> {
  const now = new Date();
  const impactIsExplained = exists(
    database
      .select({ assignments: count(reviewerAssignments.id) })
      .from(reviewerAssignments)
      .innerJoin(
        decisions,
        eq(decisions.submissionId, reviewerAssignments.submissionId),
      )
      .leftJoin(
        countedReviews,
        eq(countedReviews.assignmentId, reviewerAssignments.id),
      )
      .where(
        and(
          unpublishedAssignments(role.eventId),
          eq(reviewerAssignments.reviewerUserId, role.userId),
        ),
      )
      .having(
        and(
          eq(count(reviewerAssignments.id), explainedImpact.assignments),
          eq(count(countedReviews.assignmentId), explainedImpact.scores),
        ),
      ),
  );
  const [revoked] = await database.batch([
    database
      .update(eventRoles)
      .set({ revokedAt: now, revokedByUserId: ownerUserId })
      .where(
        and(
          eq(eventRoles.id, role.id),
          isNull(eventRoles.revokedAt),
          impactIsExplained,
        ),
      ),
    database
      .update(reviewerAssignments)
      .set({ revokedAt: now, revokedByUserId: ownerUserId })
      .where(
        and(
          eq(reviewerAssignments.eventId, role.eventId),
          eq(reviewerAssignments.reviewerUserId, role.userId),
          isNull(reviewerAssignments.revokedAt),
          exists(
            database
              .select({ id: eventRoles.id })
              .from(eventRoles)
              .where(
                and(eq(eventRoles.id, role.id), eq(eventRoles.revokedAt, now)),
              ),
          ),
        ),
      ),
  ]);
  return revoked.meta.changes > 0
    ? { ok: true }
    : { ok: false, error: "stale_revocation" };
}
