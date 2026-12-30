import { expect, test } from "vitest";

import {
  planAssignments,
  type AssignmentFacts,
} from "../src/server/reviews/assignment-plan";
import type { TrackId } from "../src/shared/cfps";
import type { UserId } from "../src/shared/events";
import type { SubmissionId } from "../src/shared/submissions";

// Intent: the approved bulk assignment plan. A reviewer never gets their own proposal,
// existing assignments are skipped, and loads are balanced by current load.

const reviewers = ["ada", "bruno", "chloe"].map(
  // The planner only compares reviewer ids, so a name can stand in.
  (name) => name as UserId,
);
const proposals = ["first", "second", "third"].map(
  // The planner only compares proposal ids, so a word can stand in.
  (id) => id as SubmissionId,
);
// The planner only compares proposal ids, so a word can stand in.
const withdrawn = "withdrawn" as SubmissionId;
// The planner only compares track ids, so a word can stand in.
const track = "platform" as TrackId;

function at<Item>(items: Item[], index: number): Item {
  const item = items[index];
  if (item === undefined) throw new Error(`Nothing at ${index}.`);
  return item;
}

type Standing = "free" | "author" | "held";
const standings: Standing[] = ["free", "author", "held"];
/** How each reviewer stands to one proposal, for all 27 cases. */
const rows = standings.flatMap((ada) =>
  standings.flatMap((bruno) =>
    standings.map((chloe): Standing[] => [ada, bruno, chloe]),
  ),
);

/** Three proposals in every combination of rows, leaving out reorderings of the same three. */
function* boards() {
  for (const [first, one] of rows.entries()) {
    for (const [second, two] of rows.slice(first).entries()) {
      for (const three of rows.slice(first + second)) yield [one, two, three];
    }
  }
}

/** Reviews each reviewer already has on proposals since withdrawn. */
const earlierLoads = [
  [0, 0, 0],
  [2, 0, 0],
  [0, 1, 3],
];

function factsFor(board: Standing[][], earlier: number[]): AssignmentFacts {
  const people = (standing: Standing) =>
    board.flatMap((row, proposal) =>
      row.flatMap((value, reviewer) =>
        value === standing
          ? [
              {
                submissionId: at(proposals, proposal),
                userId: at(reviewers, reviewer),
              },
            ]
          : [],
      ),
    );
  return {
    proposals: proposals.map((id) => ({ id, trackId: track })),
    authors: people("author"),
    assignments: [
      ...people("held").map(({ submissionId, userId }) => ({
        submissionId,
        reviewerUserId: userId,
      })),
      ...earlier.flatMap((reviews, reviewer) =>
        Array.from({ length: reviews }, () => ({
          submissionId: withdrawn,
          reviewerUserId: at(reviewers, reviewer),
        })),
      ),
    ],
  };
}

const unevenness = (loads: number[]) =>
  loads.reduce((sum, load) => sum + load * load, 0);

/** The most even result any valid plan reaches, found by trying them all. */
function mostEven(board: Standing[][], loads: number[], wanted: number) {
  let results = [loads];
  for (const row of board) {
    const free = [0, 1, 2].filter((reviewer) => row[reviewer] === "free");
    const missing = missingReviews(row, wanted);
    const choices = [0, 1, 2, 3, 4, 5, 6, 7]
      .map((bits) => free.filter((reviewer) => bits & (1 << reviewer)))
      .filter(
        (choice, index, all) =>
          choice.length === missing &&
          all.findIndex((other) => other.join() === choice.join()) === index,
      );
    results = results.flatMap((result) =>
      choices.map((choice) =>
        result.map((load, reviewer) =>
          choice.includes(reviewer) ? load + 1 : load,
        ),
      ),
    );
  }
  return Math.min(...results.map(unevenness));
}

function missingReviews(row: Standing[], wanted: number) {
  const held = row.filter((standing) => standing === "held").length;
  const free = row.filter((standing) => standing === "free").length;
  return Math.min(Math.max(0, wanted - held), free);
}

test("plans the most even valid assignment for every board of three reviewers and three proposals", () => {
  let cases = 0;
  for (const board of boards()) {
    for (const earlier of earlierLoads) {
      for (const wanted of [1, 2, 3]) {
        cases += 1;
        const plan = planAssignments(factsFor(board, earlier), {
          kind: "even",
          reviewerUserIds: reviewers,
          reviewsPerProposal: wanted,
          trackId: null,
        });
        const label = JSON.stringify({ board, earlier, wanted });
        const added = reviewers.map(() => 0);
        const planned = board.map((row) => row.map(() => false));
        for (const { submissionId, reviewerUserId } of plan.assignments) {
          const proposal = proposals.indexOf(submissionId);
          const reviewer = reviewers.indexOf(reviewerUserId);
          if (
            board[proposal]?.[reviewer] !== "free" ||
            planned[proposal]?.[reviewer]
          ) {
            throw new Error(`Not a free place: ${label}`);
          }
          at(planned, proposal)[reviewer] = true;
          added[reviewer] = at(added, reviewer) + 1;
        }
        const before = reviewers.map(
          (_, reviewer) =>
            at(earlier, reviewer) +
            board.filter((row) => row[reviewer] === "held").length,
        );
        const after = before.map(
          (load, reviewer) => load + at(added, reviewer),
        );
        const short = board.flatMap((row, proposal) => {
          const held = row.filter((standing) => standing === "held").length;
          const total = held + at(planned, proposal).filter(Boolean).length;
          if (total - held !== missingReviews(row, wanted)) {
            throw new Error(`Wrong number of reviews: ${label}`);
          }
          return total < wanted
            ? [{ submissionId: proposals[proposal], reviewers: total }]
            : [];
        });
        if (unevenness(after) !== mostEven(board, before, wanted)) {
          throw new Error(`Uneven: ${label} became ${after.join()}`);
        }
        // Comparing text keeps 32,886 cases fast.
        if (
          JSON.stringify(plan.short) !== JSON.stringify(short) ||
          JSON.stringify(plan.reviewers) !==
            JSON.stringify(
              reviewers.map((reviewerUserId, reviewer) => ({
                reviewerUserId,
                before: before[reviewer],
                added: added[reviewer],
              })),
            )
        ) {
          throw new Error(`Wrong preview: ${label}`);
        }
      }
    }
  }
  // 27 rows taken three at a time with repeats, for three earlier loads and three sizes.
  expect(cases).toBe(3_654 * 9);
});
