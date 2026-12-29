import { desc, eq, sql } from "drizzle-orm";

import { deadlineCountdown, eventHasEnded } from "../../shared/event-dates";
import { ORGANIZER_CFP_AREA } from "../../shared/event-routes";
import { groupTeamMembers } from "../../shared/event-team";
import type { Event, UserId } from "../../shared/events";
import { getWorkingAgenda } from "../agendas/repository";
import { getCfpSetup } from "../cfps/repository";
import { listCommunicationFailures } from "../communications/repository";
import type { Database } from "../database/client";
import { cfps, reviewRounds } from "../database/schema";
import { listEventTeam } from "../event-team/repository";
import { getOrganizerOnboardingBoard } from "../onboarding/repository";
import {
  getOrganizerReviewBoard,
  listOwnReviewAssignments,
} from "../reviews/board";

import { findEventForUser } from "./repository";

export async function getEventWorkspace(
  database: Database,
  userId: UserId,
  slug: string,
) {
  const event = await findEventForUser(database, userId, slug);
  if (!event) return undefined;

  const organizer = event.permissions.includes("organizer");
  const reviewer = event.permissions.includes("reviewer");
  const [cfp, review, agenda, readiness, communications, team, reviewerRound] =
    await Promise.all([
      organizer ? getCfpSetup(database, userId, slug) : null,
      organizer ? getOrganizerReviewBoard(database, userId, slug) : null,
      organizer ? getWorkingAgenda(database, userId, slug) : null,
      organizer ? getOrganizerOnboardingBoard(database, userId, slug) : null,
      organizer ? listCommunicationFailures(database, userId, slug) : null,
      event.access === "owner" ? listEventTeam(database, userId, slug) : null,
      reviewer ? getReviewerRound(database, event.id) : null,
    ]);
  const myReviews = reviewerRound
    ? (
        await listOwnReviewAssignments(database, userId, slug, reviewerRound.id)
      ).filter((assignment) => !assignment.author)
    : [];

  const now = new Date();
  const attention = organizer
    ? organizerAttention(event, now, {
        cfp,
        review,
        agenda,
        readiness,
        communications,
        team,
      })
    : [];
  // Publishing locks the round for good, so nobody can renew an outdated score there.
  const remainingReviews = myReviews.filter(
    ({ review: saved, roundState }) =>
      saved === null || (saved.stale && roundState !== "published-lock"),
  ).length;

  const statuses: EventStatus[] = organizer
    ? [
        cfpStatus(cfp),
        reviewStatus(review),
        agendaStatus(agenda),
        readinessStatus(readiness),
        ...(event.access === "owner" ? [teamStatus(team)] : []),
        communicationStatus(communications),
      ]
    : [];

  return {
    event,
    attention,
    reviewer: reviewer
      ? {
          roundStatus: reviewerRound?.status ?? "unavailable",
          remaining: remainingReviews,
          assigned: myReviews.length,
          cfpDeadline: reviewerRound?.cfpDeadline ?? null,
          cfpDeadlinePassed: reviewerRound
            ? new Date(reviewerRound.cfpDeadline) <= now
            : false,
        }
      : null,
    statuses,
  };
}

async function getReviewerRound(database: Database, eventId: string) {
  const [round] = await database
    .select({
      id: reviewRounds.id,
      status: reviewRounds.status,
      cfpDeadline: cfps.deadline,
    })
    .from(reviewRounds)
    .innerJoin(cfps, eq(cfps.id, reviewRounds.cfpId))
    .where(eq(reviewRounds.eventId, eventId))
    .orderBy(
      sql`CASE ${cfps.status} WHEN 'open' THEN 0 ELSE 1 END`,
      desc(reviewRounds.createdAt),
    )
    .limit(1);
  return round ?? null;
}

type OrganizerState = {
  cfp: Awaited<ReturnType<typeof getCfpSetup>> | null;
  review: Awaited<ReturnType<typeof getOrganizerReviewBoard>> | null;
  agenda: Awaited<ReturnType<typeof getWorkingAgenda>> | null;
  readiness: Awaited<ReturnType<typeof getOrganizerOnboardingBoard>> | null;
  communications: Awaited<ReturnType<typeof listCommunicationFailures>> | null;
  team: Awaited<ReturnType<typeof listEventTeam>> | null;
};

type EventStatus = {
  key: string;
  label: string;
  value: string;
  detail: string;
  deadline?: string;
  href: string;
};

type AttentionItem = {
  key: string;
  severity: "critical" | "warning";
  title: string;
  detail: string;
  count: number;
  href: string;
  deadline: string | null;
};

function cfpAttention(
  event: Event,
  now: Date,
  cfp: OrganizerState["cfp"],
): AttentionItem[] {
  const item = (
    severity: AttentionItem["severity"],
    title: string,
    detail: string,
    deadline: string | null,
  ) => [
    attention(
      "cfp",
      severity,
      title,
      detail,
      1,
      `/events/${event.slug}/${ORGANIZER_CFP_AREA}`,
      deadline,
    ),
  ];
  // After the event no deadline is accepted, so no call can be created or opened.
  if (!cfp?.open) {
    if (eventHasEnded(event, now)) return [];
    if (!cfp?.draft) {
      return item(
        "warning",
        "The CFP is not configured",
        "Create the proposal form before inviting submissions.",
        null,
      );
    }
    return item(
      "warning",
      "The CFP is still a draft",
      new Date(cfp.draft.deadline) <= now
        ? "Its deadline has passed. Choose a new one before opening it."
        : "Open it when the proposal form is ready.",
      cfp.draft.deadline,
    );
  }

  const { deadline } = cfp.open;
  const countdown = deadlineCountdown({
    deadline,
    timezone: event.timezone,
    now,
  });
  // Once the event is over the deadline cannot move, so there is nothing to do.
  if (countdown.status === "passed" && !eventHasEnded(event, now)) {
    return item(
      "critical",
      "The CFP deadline passed",
      "New proposals are refused. Move the deadline to reopen the call.",
      deadline,
    );
  }
  if (countdown.status === "upcoming" && countdown.withinWeek) {
    return item(
      "warning",
      `The CFP closes ${closingDay(countdown.days)}`,
      "Check the form and deadline before intake closes.",
      deadline,
    );
  }
  return [];
}

function organizerAttention(
  event: Event,
  now: Date,
  state: OrganizerState,
): AttentionItem[] {
  const items = cfpAttention(event, now, state.cfp);
  const route = (area: string) => `/events/${event.slug}/${area}`;
  if (state.review) {
    const incomplete = state.review.submissions.reduce(
      (count, submission) =>
        count +
        Math.max(0, submission.review.assigned - submission.review.completed),
      0,
    );
    const queued = state.review.submissions.filter((submission) =>
      submission.decision.status.endsWith("_queued"),
    ).length;
    if (incomplete > 0)
      items.push(
        attention(
          "review",
          "warning",
          `${incomplete} ${incomplete === 1 ? "review is" : "reviews are"} incomplete`,
          "Follow up before the review round closes.",
          incomplete,
          route("review"),
          null,
        ),
      );
    if (queued > 0)
      items.push(
        attention(
          "decisions",
          "critical",
          `${queued} queued ${queued === 1 ? "decision is" : "decisions are"} unpublished`,
          "Publish queued outcomes to notify submitters.",
          queued,
          route("review/decisions"),
          null,
        ),
      );
  }

  if (state.agenda) {
    const unplaced = state.agenda.unplacedProgramItems.length;
    const conflicts = state.agenda.items.filter(
      (item) => !item.canceled && item.conflicts.length > 0,
    ).length;
    if (conflicts > 0)
      items.push(
        attention(
          "agenda-conflicts",
          "critical",
          `${conflicts} agenda ${conflicts === 1 ? "item has" : "items have"} conflicts`,
          "Resolve room or speaker overlaps before publication.",
          conflicts,
          route("agenda"),
          null,
        ),
      );
    if (unplaced > 0)
      items.push(
        attention(
          "unplaced",
          "warning",
          `${unplaced} accepted ${unplaced === 1 ? "item is" : "items are"} unplaced`,
          "Place each accepted program item on the agenda.",
          unplaced,
          route("agenda"),
          null,
        ),
      );
  }

  if (state.readiness) {
    const blockers = state.readiness.assignments.filter(
      (assignment) => assignment.required && !assignment.completed,
    ).length;
    if (blockers > 0)
      items.push(
        attention(
          "readiness",
          "warning",
          `${blockers} readiness ${blockers === 1 ? "blocker remains" : "blockers remain"}`,
          "Review incomplete speaker requirements.",
          blockers,
          route("readiness"),
          null,
        ),
      );
  }
  if (state.communications && state.communications.length > 0) {
    items.push(
      attention(
        "communications",
        "critical",
        `${state.communications.length} ${state.communications.length === 1 ? "communication failed" : "communications failed"}`,
        "Retry delivery or inspect the terminal failure.",
        state.communications.length,
        route("communications/deliveries"),
        null,
      ),
    );
  }
  if (state.team) {
    const pending = state.team.invitations.filter(
      (invitation) => invitation.usable,
    ).length;
    const expired = state.team.invitations.filter(
      (invitation) => invitation.status === "pending" && !invitation.usable,
    ).length;
    if (expired > 0)
      items.push(
        attention(
          "team-expired",
          "critical",
          `${expired} team ${expired === 1 ? "invitation has" : "invitations have"} expired`,
          "Replace each expired invitation to send a usable link.",
          expired,
          route("team"),
          null,
        ),
      );
    if (pending > 0)
      items.push(
        attention(
          "team",
          "warning",
          `${pending} team ${pending === 1 ? "invitation is" : "invitations are"} pending`,
          "Follow up before each active invitation expires.",
          pending,
          route("team"),
          null,
        ),
      );
  }

  return items.sort((left, right) => {
    const severity = severityRank(left.severity) - severityRank(right.severity);
    if (severity !== 0) return severity;
    return deadlineTime(left.deadline) - deadlineTime(right.deadline);
  });
}

function attention(
  key: string,
  severity: AttentionItem["severity"],
  title: string,
  detail: string,
  count: number,
  href: string,
  deadline: string | null,
): AttentionItem {
  return { key, severity, title, detail, count, href, deadline };
}

function cfpStatus(cfp: OrganizerState["cfp"]) {
  const card = { key: "cfp", label: "CFP", href: ORGANIZER_CFP_AREA };
  const current = cfp?.open ?? cfp?.draft;
  if (!current) {
    return { ...card, value: "Not configured", detail: "No proposal form" };
  }
  const { deadline, publicationStatus } = current;
  if (publicationStatus === "closed") {
    return { ...card, value: "Closed", detail: "Closed", deadline };
  }
  return {
    ...card,
    value: publicationStatus === "open" ? "Open" : "Draft",
    detail: "Deadline",
    deadline,
  };
}

function reviewStatus(review: OrganizerState["review"]) {
  const completed =
    review?.submissions.reduce(
      (count, submission) => count + submission.review.completed,
      0,
    ) ?? 0;
  const assigned =
    review?.submissions.reduce(
      (count, submission) => count + submission.review.assigned,
      0,
    ) ?? 0;
  return {
    key: "review",
    label: "Review",
    value: review?.round.state ?? "Not started",
    detail: `${completed} of ${assigned} assigned reviews complete`,
    href: "review",
  };
}

function agendaStatus(agenda: OrganizerState["agenda"]) {
  const conflicts =
    agenda?.items.filter((item) => !item.canceled && item.conflicts.length > 0)
      .length ?? 0;
  return {
    key: "agenda",
    label: "Agenda",
    value:
      conflicts > 0
        ? `${conflicts} conflicts`
        : `${agenda?.items.length ?? 0} items`,
    detail: `${agenda?.unplacedProgramItems.length ?? 0} accepted items unplaced`,
    href: "agenda",
  };
}

function readinessStatus(readiness: OrganizerState["readiness"]) {
  const ready =
    readiness?.readiness.speakers.filter((speaker) => speaker.ready).length ??
    0;
  const total = readiness?.readiness.speakers.length ?? 0;
  return {
    key: "readiness",
    label: "Readiness",
    value: `${ready} of ${total} ready`,
    detail:
      total === 0
        ? "No accepted speakers"
        : `${total - ready} speakers blocked`,
    href: "readiness",
  };
}

function teamStatus(team: OrganizerState["team"]) {
  const people = team ? groupTeamMembers(team.owner, team.roles).length : 0;
  const pending =
    team?.invitations.filter((invitation) => invitation.usable).length ?? 0;
  const expired =
    team?.invitations.filter(
      (invitation) => invitation.status === "pending" && !invitation.usable,
    ).length ?? 0;
  return {
    key: "team",
    label: "Team",
    value: team
      ? `${people} ${people === 1 ? "person" : "people"}`
      : "Owner only",
    detail: team
      ? `${pending} active, ${expired} expired invitations`
      : "Team details are owner-only",
    href: "team",
  };
}

function communicationStatus(communications: OrganizerState["communications"]) {
  return {
    key: "communications",
    label: "Communications",
    value: communications?.length
      ? `${communications.length} failed`
      : "No failures",
    detail: communications?.length
      ? "Delivery needs attention"
      : "Delivery is clear",
    href: communications?.length
      ? "communications/deliveries"
      : "communications",
  };
}

function closingDay(days: number): string {
  if (days === 0) return "today";
  if (days === 1) return "tomorrow";
  return `in ${days} days`;
}

function severityRank(severity: AttentionItem["severity"]): number {
  return severity === "critical" ? 0 : 1;
}

function deadlineTime(deadline: string | null): number {
  return deadline ? Date.parse(deadline) : Number.POSITIVE_INFINITY;
}
