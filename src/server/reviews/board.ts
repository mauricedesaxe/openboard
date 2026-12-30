import {
  and,
  asc,
  eq,
  inArray,
  isNull,
  sql,
  type SQL,
  type SQLWrapper,
} from "drizzle-orm";
import { z } from "zod";

import type { UserId } from "../../shared/events";
import {
  NO_SAVED_REVIEW,
  queuedDecisionStatusSchema,
} from "../../shared/reviews";
import type { Database } from "../database/client";
import {
  reviewHistoryEvents,
  submissionAuthors,
} from "../database/review-records";
import {
  decisionPublicationItems,
  decisionPublications,
  decisions,
  eventRoles,
  events,
  formResponseAttachments,
  formResponses,
  reviewerAssignments,
  reviewRounds,
  reviews,
  submissions,
  tracks,
  storedFiles,
  user,
} from "../database/schema";
import { findEventForOrganizer } from "../events/repository";

import {
  findOpenOrLatestReviewRound,
  isAuthor,
  isCounted,
  hasStaleDecision,
  submissionIdsForCfp,
} from "./review-state";
import { listSharedAnswers } from "./shared-answers";

export async function getOrganizerReviewBoard(
  database: Database,
  userId: UserId,
  slug: string,
) {
  const event = await findEventForOrganizer(database, userId, slug);
  if (!event) return undefined;
  const round = await findOpenOrLatestReviewRound(database, event.id);
  if (!round) return undefined;

  const activeReviewers = await listActiveReviewers(database, event.id);
  const submissionRows = await database
    .select({
      id: submissions.id,
      title: submissions.title,
      abstract: submissions.abstract,
      format: submissions.format,
      status: submissions.status,
      revision: submissions.revision,
      track: tracks.name,
      trackId: tracks.id,
      decisionStatus: decisions.status,
      decisionRevision: decisions.revision,
      decisionSubmissionRevision: decisions.submissionRevision,
      publishedAt: decisionPublications.createdAt,
      publishedCountedReviews: decisionPublicationItems.countedReviews,
      publishedAverage: decisionPublicationItems.averageScore,
      published: sql<number>`EXISTS (
        SELECT 1
        FROM ${decisionPublications} AS round_publications
        WHERE round_publications.review_round_id = ${round.id}
      )`,
    })
    .from(submissions)
    .innerJoin(tracks, eq(tracks.id, submissions.trackId))
    .innerJoin(decisions, eq(decisions.submissionId, submissions.id))
    .leftJoin(
      decisionPublicationItems,
      eq(decisionPublicationItems.decisionId, decisions.id),
    )
    .leftJoin(
      decisionPublications,
      eq(decisionPublications.id, decisionPublicationItems.publicationId),
    )
    .where(eq(submissions.cfpId, round.cfpId))
    .orderBy(asc(submissions.createdAt), asc(submissions.id));
  const assignmentRows = await listRoundAssignments(database, round.id);
  const authorRows = await listAuthorReviewers(database, round.cfpId);
  const clearedRows = await listClearedOutcomes(database, round.cfpId);
  const fileRows = await listSubmissionFiles(
    database,
    submissionIdsForCfp(database, round.cfpId),
  );

  const summaries = submissionRows.map((submission) =>
    summarizeReviews(
      submission,
      assignmentRows.filter(
        (assignment) => assignment.submissionId === submission.id,
      ),
    ),
  );
  const activeAssignments = summaries.flatMap(({ review }) =>
    review.assignments.filter(({ author }) => !author),
  );

  return {
    round: {
      id: round.id,
      name: round.name,
      state: submissionRows.some(({ published }) => published)
        ? ("published-lock" as const)
        : round.status,
    },
    reviewers: activeReviewers.map((reviewer) => {
      const assignments = activeAssignments.filter(
        (assignment) => assignment.reviewerUserId === reviewer.id,
      );
      return {
        ...reviewer,
        assigned: assignments.length,
        completed: assignments.filter(({ counted }) => counted).length,
      };
    }),
    submissions: submissionRows.map((submission, index) => {
      return {
        id: submission.id,
        title: submission.title,
        abstract: submission.abstract,
        format: submission.format,
        track: submission.track,
        trackId: submission.trackId,
        status: submission.status,
        revision: submission.revision,
        fileAnswers: fileRows.filter(
          (file) => file.submissionId === submission.id,
        ),
        authorReviewerIds: authorRows
          .filter(({ submissionId }) => submissionId === submission.id)
          .map(({ userId: authorId }) => authorId),
        decision: {
          status: submission.decisionStatus,
          revision: submission.decisionRevision,
          stale: hasStaleDecision(submission),
          cleared:
            submission.decisionStatus === "pending"
              ? (clearedRows.get(
                  clearedKey(submission.id, submission.decisionRevision),
                ) ?? null)
              : null,
        },
        ...(summaries[index] ?? summarizeReviews(submission, [])),
      };
    }),
  };
}

function listActiveReviewers(database: Database, eventId: string) {
  return database
    .select({
      id: user.id,
      name: user.name,
      email: user.email,
    })
    .from(eventRoles)
    .innerJoin(user, eq(user.id, eventRoles.userId))
    .where(
      and(
        eq(eventRoles.eventId, eventId),
        eq(eventRoles.role, "reviewer"),
        isNull(eventRoles.revokedAt),
      ),
    )
    .orderBy(asc(user.email));
}

function listRoundAssignments(database: Database, reviewRoundId: string) {
  return database
    .select({
      id: reviewerAssignments.id,
      submissionId: reviewerAssignments.submissionId,
      reviewerUserId: reviewerAssignments.reviewerUserId,
      reviewerName: user.name,
      reviewerEmail: user.email,
      revokedAt: reviewerAssignments.revokedAt,
      score: reviews.score,
      comment: reviews.comment,
      revision: reviews.revision,
      submissionRevision: reviews.submissionRevision,
      author: isAuthor(database).as("author"),
      counted: isCounted(database).as("counted"),
    })
    .from(reviewerAssignments)
    .innerJoin(user, eq(user.id, reviewerAssignments.reviewerUserId))
    .leftJoin(reviews, eq(reviews.assignmentId, reviewerAssignments.id))
    .where(eq(reviewerAssignments.reviewRoundId, reviewRoundId))
    .orderBy(asc(user.name), asc(reviewerAssignments.createdAt));
}

function listAuthorReviewers(database: Database, cfpId: string) {
  return database
    .select({
      submissionId: submissionAuthors.submissionId,
      userId: submissionAuthors.userId,
    })
    .from(submissionAuthors)
    .innerJoin(submissions, eq(submissions.id, submissionAuthors.submissionId))
    .innerJoin(
      eventRoles,
      and(
        eq(eventRoles.userId, submissionAuthors.userId),
        eq(eventRoles.eventId, submissions.eventId),
        eq(eventRoles.role, "reviewer"),
        isNull(eventRoles.revokedAt),
      ),
    )
    .where(eq(submissions.cfpId, cfpId));
}

type ReviewedSubmission = {
  revision: number;
  publishedAt: Date | null;
  publishedCountedReviews: number | null;
  publishedAverage: number | null;
};

type ReviewedAssignment = {
  id: string;
  reviewerUserId: string;
  reviewerName: string;
  reviewerEmail: string;
  revokedAt: Date | null;
  score: number | null;
  comment: string | null;
  revision: number | null;
  submissionRevision: number | null;
  author: number;
  counted: number;
};

function summarizeReviews(
  submission: ReviewedSubmission,
  assignments: ReviewedAssignment[],
) {
  // Revoking access after publication must not rewrite what a published outcome shows.
  const active = assignments.filter(
    ({ revokedAt }) =>
      revokedAt === null ||
      (submission.publishedAt !== null && revokedAt >= submission.publishedAt),
  );
  // Outcomes published before versions were recorded counted every active score.
  const publishedWithoutVersions =
    submission.publishedAt !== null &&
    submission.publishedCountedReviews === null;
  const rows = active.map((assignment) =>
    summarizeAssignment(submission, assignment, publishedWithoutVersions),
  );
  const scores = rows.flatMap(({ counted, score }) =>
    counted && score !== null ? [score] : [],
  );
  const completed = submission.publishedCountedReviews ?? scores.length;
  const expected = rows.filter(
    ({ author }) => publishedWithoutVersions || !author,
  ).length;
  return {
    review: {
      assigned: Math.max(expected, completed),
      completed,
      average:
        submission.publishedCountedReviews === null
          ? averageOf(scores)
          : submission.publishedAverage,
      assignments: rows,
      history: assignments
        .filter((assignment) => !active.includes(assignment))
        .flatMap(pastReview),
    },
  };
}

function pastReview({
  id,
  reviewerName,
  reviewerEmail,
  score,
  comment,
}: ReviewedAssignment) {
  return score === null
    ? []
    : [{ id, reviewerName, reviewerEmail, score, comment }];
}

function summarizeAssignment(
  submission: ReviewedSubmission,
  assignment: ReviewedAssignment,
  publishedWithoutVersions: boolean,
) {
  const scored = assignment.score !== null;
  const author = assignment.author === 1;
  const stale =
    !publishedWithoutVersions &&
    scored &&
    assignment.submissionRevision !== submission.revision;
  // The view drops assignments revoked since a publication and scores without a
  // recorded version, both of which a published outcome still shows.
  const counted =
    submission.publishedAt === null
      ? assignment.counted === 1
      : scored && (publishedWithoutVersions || (!stale && !author));
  return {
    id: assignment.id,
    reviewerUserId: assignment.reviewerUserId,
    reviewerName: assignment.reviewerName,
    reviewerEmail: assignment.reviewerEmail,
    score: assignment.score,
    comment: assignment.comment,
    revision: assignment.revision ?? NO_SAVED_REVIEW,
    stale,
    author,
    counted,
  };
}

function averageOf(scores: number[]): number | null {
  return scores.length === 0
    ? null
    : scores.reduce((sum, score) => sum + score, 0) / scores.length;
}

// Reopening is why an outcome is pending only until the outcome next changes.
function clearedKey(submissionId: string, pendingRevision: number) {
  return `${submissionId}:${pendingRevision}`;
}

const clearedOutcomeSchema = z.object({
  revision: z.number(),
  status: queuedDecisionStatusSchema,
});

async function listClearedOutcomes(database: Database, cfpId: string) {
  const rows = await database
    .select({
      submissionId: reviewHistoryEvents.submissionId,
      detailJson: reviewHistoryEvents.detailJson,
    })
    .from(reviewHistoryEvents)
    .innerJoin(
      submissions,
      eq(submissions.id, reviewHistoryEvents.submissionId),
    )
    .where(
      and(
        eq(submissions.cfpId, cfpId),
        eq(reviewHistoryEvents.action, "outcome_cleared"),
      ),
    );
  return new Map(
    rows.map(({ submissionId, detailJson }) => {
      const cleared = clearedOutcomeSchema.parse(JSON.parse(detailJson));
      return [clearedKey(submissionId, cleared.revision + 1), cleared.status];
    }),
  );
}

export async function listOwnReviewAssignments(
  database: Database,
  userId: UserId,
  slug: string,
  reviewRoundId?: string,
) {
  const assigned = and(
    eq(events.slug, slug),
    eq(reviewerAssignments.reviewerUserId, userId),
    reviewRoundId
      ? eq(reviewerAssignments.reviewRoundId, reviewRoundId)
      : undefined,
    isNull(reviewerAssignments.revokedAt),
  );
  const rows = await selectOwnAssignments(database, userId, assigned);
  const submissionIds = assignedSubmissionIds(database, assigned);
  const sharedAnswers = await listSharedAnswers(database, submissionIds);
  const files = await listSubmissionFiles(database, submissionIds);
  return rows.map((row) => ({
    assignmentId: row.assignmentId,
    roundState: row.published ? ("published-lock" as const) : row.roundStatus,
    author: row.author === 1,
    submission: {
      id: row.submissionId,
      revision: row.submissionRevision,
      title: row.title,
      abstract: row.abstract,
      format: row.format,
      track: row.track,
      sharedAnswers: sharedAnswers.get(row.submissionId) ?? [],
      fileAnswers: files.filter(
        (file) => file.submissionId === row.submissionId,
      ),
    },
    review:
      row.score === null
        ? null
        : {
            score: row.score,
            comment: row.comment ?? null,
            revision: row.reviewRevision ?? NO_SAVED_REVIEW,
            // Outcomes published before versions were recorded need no new review.
            stale:
              row.publishedWithoutVersions !== 1 &&
              row.reviewedSubmissionRevision !== row.submissionRevision,
            excluded: row.author === 1 && row.outcomePublished !== 1,
          },
  }));
}

function selectOwnAssignments(
  database: Database,
  userId: UserId,
  assigned: SQL | undefined,
) {
  return database
    .select({
      assignmentId: reviewerAssignments.id,
      roundStatus: reviewRounds.status,
      submissionId: submissions.id,
      submissionRevision: submissions.revision,
      title: submissions.title,
      abstract: submissions.abstract,
      format: submissions.format,
      track: tracks.name,
      score: reviews.score,
      comment: reviews.comment,
      reviewRevision: reviews.revision,
      reviewedSubmissionRevision: reviews.submissionRevision,
      author: isAuthor(database).as("author"),
      outcomePublished: sql<number>`${decisionPublicationItems.decisionId} IS NOT NULL`,
      publishedWithoutVersions: sql<number>`${decisionPublicationItems.decisionId} IS NOT NULL AND ${decisionPublicationItems.countedReviews} IS NULL`,
      published: sql<number>`EXISTS (
        SELECT 1
        FROM ${decisionPublications}
        WHERE ${decisionPublications.reviewRoundId} = ${reviewerAssignments.reviewRoundId}
      )`,
    })
    .from(reviewerAssignments)
    .innerJoin(
      reviewRounds,
      eq(reviewRounds.id, reviewerAssignments.reviewRoundId),
    )
    .innerJoin(events, eq(events.id, reviewerAssignments.eventId))
    .innerJoin(
      submissions,
      eq(submissions.id, reviewerAssignments.submissionId),
    )
    .innerJoin(tracks, eq(tracks.id, submissions.trackId))
    .innerJoin(decisions, eq(decisions.submissionId, submissions.id))
    .leftJoin(
      decisionPublicationItems,
      eq(decisionPublicationItems.decisionId, decisions.id),
    )
    .innerJoin(
      eventRoles,
      and(
        eq(eventRoles.eventId, reviewerAssignments.eventId),
        eq(eventRoles.userId, userId),
        eq(eventRoles.role, "reviewer"),
        isNull(eventRoles.revokedAt),
      ),
    )
    .leftJoin(reviews, eq(reviews.assignmentId, reviewerAssignments.id))
    .where(and(assigned, eq(submissions.status, "active")))
    .orderBy(asc(submissions.title));
}

function assignedSubmissionIds(database: Database, assigned: SQL | undefined) {
  return database
    .select({ id: reviewerAssignments.submissionId })
    .from(reviewerAssignments)
    .innerJoin(events, eq(events.id, reviewerAssignments.eventId))
    .where(assigned);
}

async function listSubmissionFiles(
  database: Database,
  submissionIds: SQLWrapper,
) {
  return database
    .select({
      submissionId: formResponses.submissionId,
      fieldKey: formResponseAttachments.fieldKey,
      id: storedFiles.id,
      fileName: storedFiles.fileName,
      contentType: storedFiles.contentType,
      sizeBytes: storedFiles.sizeBytes,
    })
    .from(formResponseAttachments)
    .innerJoin(
      formResponses,
      eq(formResponses.id, formResponseAttachments.formResponseId),
    )
    .innerJoin(
      storedFiles,
      eq(storedFiles.id, formResponseAttachments.storedFileId),
    )
    .where(inArray(formResponses.submissionId, submissionIds))
    .then((rows) =>
      rows.map((row) => ({
        ...row,
        url: `/api/submission-files/${row.id}`,
      })),
    );
}
