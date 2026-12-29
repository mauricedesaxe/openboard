import { describe, expect, test } from "vitest";

import {
  previewAddresses,
  waitForSteadyAnswers,
} from "../scripts/wait-for-preview.mjs";

const addresses = previewAddresses("preview-schedule");
const addressNames = addresses.map(({ name }) => name);

// Each round is the name of the address that fails in it, or null for a good
// round.
async function roundsUntilReady({ failures, steadyRounds }) {
  let round = 0;
  const ready = await waitForSteadyAnswers({
    addresses,
    ask: ({ name }) =>
      Promise.resolve(
        failures[round] === name
          ? { ok: false, status: "404" }
          : { ok: true, status: "200" },
      ),
    steadyRounds,
    maxRounds: failures.length,
    pause: () => Promise.resolve(),
    report: () => {
      round += 1;
    },
  });
  return { ready, rounds: round };
}

function everySequence(length, choices) {
  if (length === 0) return [[]];
  return everySequence(length - 1, choices).flatMap((sequence) =>
    choices.map((choice) => [...sequence, choice]),
  );
}

describe("preview readiness", () => {
  // Intent: the schedule comparison starts only once the new preview answers
  // steadily. The answers are those of the preview job that failed on batch
  // pull request 181.
  test("keeps waiting when the schedule fails after one good round", async () => {
    const failures = ["page", "page", null, "schedule", null, null, null];

    expect(await roundsUntilReady({ failures, steadyRounds: 3 })).toEqual({
      ready: true,
      rounds: 7,
    });
  });

  // Intent: the same rule, for every order in which the five addresses can
  // fail, one at a time, over six rounds.
  test("is ready exactly when three good rounds in a row have just ended", async () => {
    const sequences = everySequence(6, [null, ...addressNames]);
    expect(sequences).toHaveLength(46_656);

    for (const failures of sequences) {
      const pattern = failures.map((name) => (name ? "x" : ".")).join("");
      const firstSteady = pattern.indexOf("...");
      const expected =
        firstSteady === -1
          ? { ready: false, rounds: 6 }
          : { ready: true, rounds: firstSteady + 3 };

      const actual = await roundsUntilReady({ failures, steadyRounds: 3 });
      if (
        actual.ready !== expected.ready ||
        actual.rounds !== expected.rounds
      ) {
        expect({ failures, ...actual }).toEqual({ failures, ...expected });
      }
    }
  });
});
