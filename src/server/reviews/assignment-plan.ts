import type {
  AssignmentPlan,
  AssignmentRequest,
  EvenAssignmentRequest,
  TickedAssignmentRequest,
} from "../../shared/assignment-plans";
import type { TrackId } from "../../shared/cfps";
import type { UserId } from "../../shared/events";
import type { SubmissionId } from "../../shared/submissions";

export type AssignmentFacts = {
  /** Active proposals in the order they arrived. */
  proposals: Array<{ id: SubmissionId; trackId: TrackId }>;
  /** Active assignments of the round, those on withdrawn proposals included. */
  assignments: Array<{ submissionId: SubmissionId; reviewerUserId: UserId }>;
  authors: Array<{ submissionId: SubmissionId; userId: UserId }>;
};

/** One proposal's place in an even plan. */
type Slot = {
  submissionId: SubmissionId;
  /** Reviewers it already has whose scores can count. */
  reviewers: number;
  candidates: UserId[];
  wanted: number;
  planned: Set<UserId>;
};

export function planAssignments(
  facts: AssignmentFacts,
  request: AssignmentRequest,
): AssignmentPlan {
  const authors = peopleByProposal(
    facts.authors.map(({ submissionId, userId }) => [submissionId, userId]),
  );
  const held = peopleByProposal(
    facts.assignments.map(({ submissionId, reviewerUserId }) => [
      submissionId,
      reviewerUserId,
    ]),
  );
  return request.kind === "even"
    ? planEvenly(facts, request, authors, held)
    : planTicked(facts, request, authors, held);
}

type PeopleByProposal = ReadonlyMap<SubmissionId, ReadonlySet<UserId>>;

function peopleByProposal(
  pairs: Array<[SubmissionId, UserId]>,
): PeopleByProposal {
  const people = new Map<SubmissionId, Set<UserId>>();
  for (const [submissionId, userId] of pairs) {
    const known = people.get(submissionId) ?? new Set();
    known.add(userId);
    people.set(submissionId, known);
  }
  return people;
}

/** Counts as the board does: an assignment on the reviewer's own proposal is no work. */
function currentLoad(
  facts: AssignmentFacts,
  authors: PeopleByProposal,
  reviewer: UserId,
) {
  return facts.assignments.filter(
    ({ submissionId, reviewerUserId }) =>
      reviewerUserId === reviewer && !authors.get(submissionId)?.has(reviewer),
  ).length;
}

function planTicked(
  facts: AssignmentFacts,
  { reviewerUserId, submissionIds }: TickedAssignmentRequest,
  authors: PeopleByProposal,
  held: PeopleByProposal,
): AssignmentPlan {
  const active = new Set(facts.proposals.map(({ id }) => id));
  const assignments: AssignmentPlan["assignments"] = [];
  const skipped: AssignmentPlan["skipped"] = [];
  for (const submissionId of submissionIds) {
    if (!active.has(submissionId)) {
      skipped.push({ submissionId, reason: "unavailable" });
    } else if (authors.get(submissionId)?.has(reviewerUserId)) {
      skipped.push({ submissionId, reason: "author" });
    } else if (held.get(submissionId)?.has(reviewerUserId)) {
      skipped.push({ submissionId, reason: "already_assigned" });
    } else {
      assignments.push({ submissionId, reviewerUserId });
    }
  }
  return {
    assignments,
    reviewers: [
      {
        reviewerUserId,
        before: currentLoad(facts, authors, reviewerUserId),
        added: assignments.length,
      },
    ],
    short: [],
    skipped,
  };
}

function planEvenly(
  facts: AssignmentFacts,
  { reviewerUserIds, reviewsPerProposal, trackId }: EvenAssignmentRequest,
  authors: PeopleByProposal,
  held: PeopleByProposal,
): AssignmentPlan {
  const slots = facts.proposals
    .filter((proposal) => trackId === null || proposal.trackId === trackId)
    .map(({ id }): Slot => {
      const current = [...(held.get(id) ?? [])];
      const writers = authors.get(id);
      const reviewers = current.filter(
        (person) => !writers?.has(person),
      ).length;
      const candidates = reviewerUserIds.filter(
        (reviewer) => !writers?.has(reviewer) && !current.includes(reviewer),
      );
      const missing = Math.max(0, reviewsPerProposal - reviewers);
      return {
        submissionId: id,
        reviewers,
        candidates,
        wanted: Math.min(missing, candidates.length),
        planned: new Set(),
      };
    });
  const before = new Map(
    reviewerUserIds.map((reviewer) => [
      reviewer,
      currentLoad(facts, authors, reviewer),
    ]),
  );
  const loads = new Map(before);
  giveToLeastLoaded(slots, loads);
  evenOut(slots, loads);
  return {
    assignments: slots.flatMap(({ submissionId, planned, candidates }) =>
      candidates
        .filter((reviewer) => planned.has(reviewer))
        .map((reviewerUserId) => ({ submissionId, reviewerUserId })),
    ),
    reviewers: reviewerUserIds.map((reviewer) => ({
      reviewerUserId: reviewer,
      before: loadOf(before, reviewer),
      added: loadOf(loads, reviewer) - loadOf(before, reviewer),
    })),
    short: slots
      .map(({ submissionId, reviewers, planned }) => ({
        submissionId,
        reviewers: reviewers + planned.size,
      }))
      .filter(({ reviewers }) => reviewers < reviewsPerProposal),
    skipped: [],
  };
}

type Loads = Map<UserId, number>;

function loadOf(loads: ReadonlyMap<UserId, number>, reviewer: UserId) {
  return loads.get(reviewer) ?? 0;
}

function move(slot: Slot, loads: Loads, from: UserId | null, to: UserId) {
  if (from !== null) {
    slot.planned.delete(from);
    loads.set(from, loadOf(loads, from) - 1);
  }
  slot.planned.add(to);
  loads.set(to, loadOf(loads, to) + 1);
}

function giveToLeastLoaded(slots: Slot[], loads: Loads) {
  // Proposals with the least choice go first, so the others can balance around them.
  const spare = (slot: Slot) => slot.candidates.length - slot.wanted;
  for (const slot of slots.toSorted((a, b) => spare(a) - spare(b))) {
    const chosen = slot.candidates
      .toSorted((a, b) => loadOf(loads, a) - loadOf(loads, b))
      .slice(0, slot.wanted);
    for (const reviewer of chosen) move(slot, loads, null, reviewer);
  }
}

/**
 * Hands planned reviews from busier to less busy reviewers until no chain of such hand-overs
 * brings two loads closer. One hand-over is not always enough: the busiest reviewer may share
 * no proposal with the least busy one and reach them only through a third.
 */
function evenOut(slots: Slot[], loads: Loads) {
  let chain = findChain(slots, loads);
  // Every chain lowers the sum of squared loads, so this ends.
  while (chain) {
    for (const { slot, from, to } of chain) move(slot, loads, from, to);
    chain = findChain(slots, loads);
  }
}

type HandOver = { slot: Slot; from: UserId; to: UserId };

function findChain(slots: Slot[], loads: Loads): HandOver[] | undefined {
  const busiestFirst = [...loads.keys()].toSorted(
    (a, b) => loadOf(loads, b) - loadOf(loads, a),
  );
  for (const start of busiestFirst) {
    const chains = new Map<UserId, HandOver[]>([[start, []]]);
    // A Map visits the entries added while it is read, so this is a breadth-first search.
    for (const [from, chain] of chains) {
      if (loadOf(loads, start) - loadOf(loads, from) >= 2) return chain;
      for (const slot of slots) {
        if (!slot.planned.has(from)) continue;
        for (const to of slot.candidates) {
          if (slot.planned.has(to) || chains.has(to)) continue;
          chains.set(to, [...chain, { slot, from, to }]);
        }
      }
    }
  }
  return undefined;
}
