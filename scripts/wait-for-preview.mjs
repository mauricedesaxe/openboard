import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";

import { z } from "zod";

// At least 18 seconds of good answers. One good round is not enough: a new
// worker has answered 200 and then failed a request seconds later.
const goodRoundsNeeded = 10;
const roundLimit = 60;
const pauseMs = 2_000;
const requestTimeoutMs = 10_000;

export function previewAddresses(eventSlug) {
  return [
    { name: "page", path: "/", contains: 'id="root"' },
    { name: "sign-in", path: "/api/auth/get-session" },
    {
      name: "schedule page",
      path: `/events/${eventSlug}/schedule`,
      contains: 'id="root"',
    },
    { name: "schedule", path: `/api/v1/events/${eventSlug}/schedule` },
    { name: "calendar", path: `/api/v1/events/${eventSlug}/schedule.ics` },
  ];
}

export async function waitForSteadyAnswers({
  addresses,
  ask,
  steadyRounds,
  maxRounds,
  pause,
  report,
}) {
  let steady = 0;
  for (let round = 1; round <= maxRounds; round += 1) {
    const answers = await Promise.all(
      addresses.map(async (address) => ({
        name: address.name,
        ...(await ask(address)),
      })),
    );
    steady = answers.every((answer) => answer.ok) ? steady + 1 : 0;
    report({ round, steady, answers });
    if (steady === steadyRounds) return true;
    if (round < maxRounds) await pause();
  }
  return false;
}

async function askPreview(baseUrl, { path, contains }) {
  try {
    const response = await fetch(new URL(path, baseUrl), {
      // A kept-alive connection stays on one edge server, which would hide the
      // servers the new worker has not reached yet.
      headers: { Connection: "close" },
      redirect: "manual",
      signal: AbortSignal.timeout(requestTimeoutMs),
    });
    const body = await response.text();
    if (response.status !== 200) {
      return { ok: false, status: `${response.status}`, body };
    }
    if (contains && !body.includes(contains)) {
      return { ok: false, status: "200 without the app", body };
    }
    return { ok: true, status: "200", body };
  } catch (error) {
    const reason = error.cause?.code ?? error.name;
    return { ok: false, status: `no answer (${reason})`, body: "" };
  }
}

async function main() {
  const [baseUrl, eventSlug] = z
    .tuple([z.url(), z.string().min(1)])
    .parse(process.argv.slice(2));

  let lastAnswers = [];
  const ready = await waitForSteadyAnswers({
    addresses: previewAddresses(eventSlug),
    ask: (address) => askPreview(baseUrl, address),
    steadyRounds: goodRoundsNeeded,
    maxRounds: roundLimit,
    pause: () => sleep(pauseMs),
    report: ({ round, steady, answers }) => {
      lastAnswers = answers;
      const statuses = answers.map(({ name, status }) => `${name} ${status}`);
      console.log(
        `round ${round} of ${roundLimit}: ${statuses.join(", ")}; ${steady} of ${goodRoundsNeeded} good in a row`,
      );
    },
  });
  if (ready) {
    console.log(`Preview OK: ${baseUrl}`);
    return;
  }

  console.error("The preview did not answer steadily.");
  for (const { name, status, body } of lastAnswers.filter(({ ok }) => !ok)) {
    console.error(`${name}: ${status} ${body.slice(0, 500)}`);
  }
  process.exitCode = 1;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  await main();
}
