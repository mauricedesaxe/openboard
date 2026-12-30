import { and, desc, eq, exists, sql } from "drizzle-orm";

import type { Database } from "../database/client";
import { countedReviews, submissionAuthors } from "../database/review-records";
import {
  cfps,
  reviewerAssignments,
  reviewRounds,
  submissions,
} from "../database/schema";

export async function findOpenOrLatestReviewRound(
  database: Database,
  eventId: string,
) {
  const [round] = await database
    .select({
      id: reviewRounds.id,
      eventId: reviewRounds.eventId,
      cfpId: reviewRounds.cfpId,
      name: reviewRounds.name,
      status: reviewRounds.status,
      openedAt: reviewRounds.openedAt,
      closedAt: reviewRounds.closedAt,
      createdAt: reviewRounds.createdAt,
      updatedAt: reviewRounds.updatedAt,
    })
    .from(reviewRounds)
    .innerJoin(cfps, eq(cfps.id, reviewRounds.cfpId))
    .where(eq(reviewRounds.eventId, eventId))
    .orderBy(
      sql`CASE ${cfps.status} WHEN 'open' THEN 0 ELSE 1 END`,
      desc(reviewRounds.createdAt),
    )
    .limit(1);
  return round;
}

export function isAuthor(database: Database) {
  return sql<number>`${exists(
    database
      .select({ userId: submissionAuthors.userId })
      .from(submissionAuthors)
      .where(
        and(
          eq(submissionAuthors.submissionId, reviewerAssignments.submissionId),
          eq(submissionAuthors.userId, reviewerAssignments.reviewerUserId),
        ),
      ),
  )}`;
}

export function isCounted(database: Database) {
  return sql<number>`${exists(
    database
      .select({ assignmentId: countedReviews.assignmentId })
      .from(countedReviews)
      .where(eq(countedReviews.assignmentId, reviewerAssignments.id)),
  )}`;
}

export function submissionIdsForCfp(database: Database, cfpId: string) {
  return database
    .select({ id: submissions.id })
    .from(submissions)
    .where(eq(submissions.cfpId, cfpId));
}

export function hasStaleDecision(submission: {
  revision: number;
  decisionStatus: string;
  decisionSubmissionRevision: number | null;
}) {
  const queued =
    submission.decisionStatus === "accept_queued" ||
    submission.decisionStatus === "decline_queued";
  return (
    queued && submission.decisionSubmissionRevision !== submission.revision
  );
}
