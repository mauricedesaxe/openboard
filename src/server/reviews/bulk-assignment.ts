import { isDeepStrictEqual } from "node:util";

import { sql, type SQL } from "drizzle-orm";
import { z } from "zod";

import type {
  AssignmentPlan,
  AssignmentRequest,
  PreviewAssignmentPlanInput,
  SaveAssignmentPlanInput,
} from "../../shared/assignment-plans";
import type { TrackId } from "../../shared/cfps";
import type { UserId } from "../../shared/events";
import type { SubmissionId } from "../../shared/submissions";
import type { Database } from "../database/client";
import { findEventForOrganizer } from "../events/repository";

import { planAssignments } from "./assignment-plan";
import { refusedWrite, type ReviewWriteError } from "./errors";
import { findOpenOrLatestReviewRound } from "./review-state";

type Result<T> =
  { ok: true; value: T } | { ok: false; error: ReviewWriteError };

const submissionId = z.string().transform(
  // Read from submissions.id or a foreign key to it.
  (value) => value as SubmissionId,
);
const userId = z.string().transform(
  // Read from a foreign key to user.id.
  (value) => value as UserId,
);
const factsSchema = z.object({
  roundStatus: z.enum(["draft", "open", "closed"]),
  reviewers: z.array(userId),
  proposals: z.array(
    z.object({
      id: submissionId,
      trackId: z.string().transform(
        // Read from a foreign key to tracks.id.
        (value) => value as TrackId,
      ),
    }),
  ),
  assignments: z.array(z.object({ submissionId, reviewerUserId: userId })),
  authors: z.array(z.object({ submissionId, userId })),
});

type Round = { id: string; cfpId: string; eventId: string };

/**
 * Everything a plan depends on, as one text value in a fixed order. The save repeats this
 * expression inside its own statement, so equal text means nothing has changed since the read.
 */
function factsExpression({ id, cfpId, eventId }: Round): SQL {
  return sql`json_object(
    'roundStatus', (SELECT status FROM review_rounds WHERE id = ${id}),
    'reviewers', json((
      SELECT json_group_array(user_id ORDER BY user_id)
      FROM event_roles
      WHERE event_id = ${eventId} AND role = 'reviewer' AND revoked_at IS NULL
    )),
    'proposals', json((
      SELECT json_group_array(
        json_object('id', id, 'trackId', track_id) ORDER BY created_at, id
      )
      FROM submissions
      WHERE cfp_id = ${cfpId} AND status = 'active'
    )),
    'assignments', json((
      SELECT json_group_array(
        json_object('submissionId', submission_id, 'reviewerUserId', reviewer_user_id)
        ORDER BY submission_id, reviewer_user_id
      )
      FROM reviewer_assignments
      WHERE review_round_id = ${id} AND revoked_at IS NULL
    )),
    'authors', json((
      SELECT json_group_array(
        json_object('submissionId', submission_authors.submission_id, 'userId', submission_authors.user_id)
        ORDER BY submission_authors.submission_id, submission_authors.user_id
      )
      FROM submissions
      INNER JOIN submission_authors ON submission_authors.submission_id = submissions.id
      WHERE submissions.cfp_id = ${cfpId}
        AND submission_authors.user_id IN (
          SELECT user_id FROM event_roles
          WHERE event_id = ${eventId} AND role = 'reviewer' AND revoked_at IS NULL
        )
    ))
  )`;
}

async function planFromCurrentFacts(
  database: Database,
  actorUserId: UserId,
  slug: string,
  request: AssignmentRequest,
): Promise<Result<{ round: Round; facts: string; plan: AssignmentPlan }>> {
  const event = await findEventForOrganizer(database, actorUserId, slug);
  if (!event) return { ok: false, error: "not_found" };
  const round = await findOpenOrLatestReviewRound(database, event.id);
  if (!round) return { ok: false, error: "not_found" };
  const row = await database.get<{ facts: string }>(
    sql`SELECT ${factsExpression(round)} AS facts`,
  );
  const facts = factsSchema.parse(JSON.parse(row.facts));
  if (facts.roundStatus === "closed") {
    return { ok: false, error: "round_not_open" };
  }
  const chosen =
    request.kind === "even"
      ? request.reviewerUserIds
      : [request.reviewerUserId];
  if (!chosen.every((reviewer) => facts.reviewers.includes(reviewer))) {
    return { ok: false, error: "reviewer_unavailable" };
  }
  return {
    ok: true,
    value: { round, facts: row.facts, plan: planAssignments(facts, request) },
  };
}

export async function previewAssignmentPlan(
  database: Database,
  actorUserId: UserId,
  { slug, request }: PreviewAssignmentPlanInput,
) {
  const planned = await planFromCurrentFacts(
    database,
    actorUserId,
    slug,
    request,
  );
  if (!planned.ok) return planned;
  const { plan, round } = planned.value;
  const [reviewers, proposals] = await Promise.all([
    labels(
      database,
      sql`SELECT id, COALESCE(NULLIF(name, ''), email) AS label FROM user WHERE`,
      plan.reviewers.map(({ reviewerUserId }) => reviewerUserId),
    ),
    labels(
      database,
      // A ticked id can come from another event, whose titles are not this organizer's to read.
      sql`SELECT id, title AS label FROM submissions WHERE cfp_id = ${round.cfpId} AND`,
      [...plan.short, ...plan.skipped].map((proposal) => proposal.submissionId),
    ),
  ]);
  return { ok: true as const, value: { plan, reviewers, proposals } };
}

/** Completes a selection ending in WHERE or AND with the ids, in one JSON parameter for any number. */
async function labels(
  database: Database,
  selection: SQL,
  ids: string[],
): Promise<Record<string, string>> {
  const rows = await database.all<{ id: string; label: string }>(
    sql`${selection} id IN (SELECT value FROM json_each(${JSON.stringify(ids)}))`,
  );
  return Object.fromEntries(rows.map(({ id, label }) => [id, label]));
}

export async function saveAssignmentPlan(
  database: Database,
  actorUserId: UserId,
  { slug, request, plan }: SaveAssignmentPlanInput,
): Promise<Result<{ assigned: number }>> {
  const current = await planFromCurrentFacts(
    database,
    actorUserId,
    slug,
    request,
  );
  if (!current.ok) {
    return current.error === "reviewer_unavailable"
      ? { ok: false, error: "stale_assignment_plan" }
      : current;
  }
  const { round, facts, plan: currentPlan } = current.value;
  if (!isDeepStrictEqual(plan, currentPlan)) {
    return { ok: false, error: "stale_assignment_plan" };
  }
  const rows = plan.assignments.map((assignment) => [
    crypto.randomUUID(),
    assignment.submissionId,
    assignment.reviewerUserId,
  ]);
  try {
    // One statement with one JSON parameter stores every row or none. D1 allows 2 MB in a
    // parameter, about 15,000 assignments.
    const result = await database.run(sql`
      INSERT INTO reviewer_assignments (
        id, event_id, review_round_id, submission_id, reviewer_user_id,
        assigned_by_user_id, created_at
      )
      SELECT
        json_extract(value, '$[0]'), ${round.eventId}, ${round.id},
        json_extract(value, '$[1]'), json_extract(value, '$[2]'),
        ${actorUserId}, ${Date.now()}
      FROM json_each(${JSON.stringify(rows)})
      WHERE (SELECT ${factsExpression(round)}) = ${facts}
    `);
    return result.meta.changes === 0
      ? { ok: false, error: "stale_assignment_plan" }
      : { ok: true, value: { assigned: rows.length } };
  } catch (error: unknown) {
    return refusedWrite(error, []);
  }
}
