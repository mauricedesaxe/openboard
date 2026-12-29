import { afterEach, describe, expect, test } from "vitest";
import { z } from "zod";

import { createDatabase } from "../src/server/database/client";
import { reserveAuthenticationAttempt } from "../src/server/identity/sign-in-limits";

import { testEnvironment, workerFetch } from "./support";

// Intent: people sharing a network can all sign in, a refusal says when to
// retry, and the recipient, code and network limits still hold (QA group H02).

const SECOND = 1000;
const MINUTE = 60 * SECOND;
const HOUR = 60 * MINUTE;
const NOON = Date.UTC(2027, 4, 12, 12);

const limitedSchema = z.object({
  code: z.literal("AUTHENTICATION_RATE_LIMITED"),
  limit: z.enum(["recipient", "network"]),
  retryAfterSeconds: z.number(),
});

afterEach(forgetAttempts);

describe("signing in from a shared network", () => {
  test("lets five people behind one address sign in within a minute", async () => {
    const statuses = [];
    for (const name of ["ana", "ben", "chloe", "dev", "eva"]) {
      const email = `${name}@shared-network.example.com`;
      const code = await requestCode(email, "198.51.100.20");
      statuses.push(await verify(email, code, "198.51.100.20"));
    }
    expect(statuses.map(({ status }) => status)).toEqual([
      200, 200, 200, 200, 200,
    ]);
  });

  test("refuses a fourth quick try without spending the code or stopping a neighbour", async () => {
    const network = "198.51.100.21";
    const code = await requestCode("quick@example.com", network);
    for (const wrong of wrongCodes(code, 3)) {
      const attempt = await verify("quick@example.com", wrong, network);
      expect(attempt.status).toBe(400);
    }

    const refused = await verify("quick@example.com", code, network);
    expect(refused.status).toBe(429);
    const body = limitedSchema.parse(await refused.json());
    expect(body.limit).toBe("recipient");
    expect(body.retryAfterSeconds).toBeGreaterThan(50);
    expect(body.retryAfterSeconds).toBeLessThanOrEqual(60);
    expect(refused.headers.get("Retry-After")).toBe(
      String(body.retryAfterSeconds),
    );

    const neighbourCode = await requestCode("neighbour@example.com", network);
    const neighbour = await verify(
      "neighbour@example.com",
      neighbourCode,
      network,
    );
    expect(neighbour.status).toBe(200);

    await forgetAttempts();
    const accepted = await verify("quick@example.com", code, network);
    expect(accepted.status).toBe(200);
  });

  test("counts one recipient however the address is written", async () => {
    const network = "198.51.100.22";
    await requestCode("spelling@example.com", network);
    await requestCode("Spelling@Example.com", network);
    await requestCode("SPELLING@EXAMPLE.COM", network);
    const refused = await workerFetch(
      "/api/auth/email-otp/send-verification-otp",
      authRequest({ email: "spelling@example.com", type: "sign-in" }, network),
    );
    expect(refused.status).toBe(429);
  });

  test("kills a code after five wrong tries even when the minute limit has passed", async () => {
    const network = "198.51.100.23";
    const code = await requestCode("guesser@example.com", network);
    for (const wrong of wrongCodes(code, 5)) {
      await forgetAttempts();
      const attempt = await verify("guesser@example.com", wrong, network);
      expect(attempt.status).toBe(400);
    }
    await forgetAttempts();
    const spent = await verify("guesser@example.com", code, network);
    expect(spent.status).toBe(403);
    expect(await spent.json()).toMatchObject({ code: "TOO_MANY_ATTEMPTS" });
  });

  test("allows three of twelve simultaneous requests for one recipient", async () => {
    const outcomes = await Promise.all(
      Array.from({ length: 12 }, () => reserve("together", NOON)),
    );
    expect(outcomes.filter(({ allowed }) => allowed)).toHaveLength(3);
  });
});

describe("the limits across generated traffic", () => {
  // Rule: in any 60 seconds one network makes at most 3 attempts for one
  // recipient and 30 in all, and in any hour at most 180. Nothing below those
  // limits is refused, and a refusal names the first second that is allowed.
  test.each([
    { seed: 11, people: 3, attempts: 150, longestGapMs: 25 * SECOND },
    { seed: 12, people: 40, attempts: 260, longestGapMs: 3 * SECOND },
    { seed: 13, people: 90, attempts: 420, longestGapMs: 14 * SECOND },
  ])(
    "holds for $attempts attempts by $people people (seed $seed)",
    async ({ seed, people, attempts, longestGapMs }) => {
      const random = seededRandom(seed);
      const accepted: { at: number; person: string }[] = [];
      const refusedBy = { network: 0, recipient: 0 };
      let now = NOON;
      for (let index = 0; index < attempts; index += 1) {
        now += Math.floor(random() ** 3 * longestGapMs);
        const person = `person-${Math.floor(random() * people)}`;
        const wait = expectedWaitMs(accepted, person, now);
        const outcome = await reserve(person, now);

        expect(outcome.allowed, `attempt ${index}`).toBe(wait === 0);
        if (outcome.allowed) {
          accepted.push({ at: now, person });
          continue;
        }
        refusedBy[outcome.limit] += 1;
        expect(outcome.retryAfterSeconds).toBe(Math.ceil(wait / SECOND));
      }
      expect(refusedBy.network + refusedBy.recipient).toBeGreaterThan(0);
    },
    30_000,
  );

  test("opens again exactly at the promised second", async () => {
    for (const at of [0, 10_400, 21_700]) await reserve("ana", NOON + at);
    const refused = await reserve("ana", NOON + 30_100);
    expect(refused).toEqual({
      allowed: false,
      limit: "recipient",
      retryAfterSeconds: 30,
    });
    expect((await reserve("ana", NOON + 59_999)).allowed).toBe(false);
    expect((await reserve("ana", NOON + 60_100)).allowed).toBe(true);
  });
});

/** The rule worked out from the accepted attempts alone. */
function expectedWaitMs(
  accepted: { at: number; person: string }[],
  person: string,
  now: number,
): number {
  const own = accepted.filter((attempt) => attempt.person === person);
  return Math.max(
    waitFor(own, 3, MINUTE, now),
    waitFor(accepted, 30, MINUTE, now),
    waitFor(accepted, 180, HOUR, now),
  );
}

function waitFor(
  attempts: { at: number }[],
  max: number,
  windowMs: number,
  now: number,
): number {
  const recent = attempts.filter(({ at }) => now - at < windowMs);
  if (recent.length < max) return 0;
  // recent holds at least max entries here.
  return recent[recent.length - max]!.at + windowMs - now;
}

function reserve(recipient: string, now: number) {
  return reserveAuthenticationAttempt(createDatabase(testEnvironment.DB), {
    action: "verify-code",
    keySecret: "test-secret-that-is-at-least-thirty-two-characters",
    network: "198.51.100.99",
    now,
    recipient,
  });
}

async function requestCode(email: string, network: string): Promise<string> {
  const sent = await workerFetch(
    "/api/auth/email-otp/send-verification-otp",
    authRequest({ email, type: "sign-in" }, network),
  );
  expect(sent.status).toBe(200);
  const captured = await workerFetch(
    `/api/dev/auth-code?email=${encodeURIComponent(email)}`,
  );
  return z.object({ code: z.string() }).parse(await captured.json()).code;
}

function verify(email: string, otp: string, network: string) {
  return workerFetch(
    "/api/auth/sign-in/email-otp",
    authRequest({ email, otp }, network),
  );
}

function authRequest(body: unknown, network: string): RequestInit {
  return {
    method: "POST",
    body: JSON.stringify(body),
    headers: {
      "CF-Connecting-IP": network,
      "Content-Type": "application/json",
    },
  };
}

function wrongCodes(code: string, count: number): string[] {
  return Array.from({ length: count }, (_, index) =>
    String((Number(code) + index + 1) % 1_000_000).padStart(6, "0"),
  );
}

async function forgetAttempts(): Promise<void> {
  await testEnvironment.DB.prepare("DELETE FROM authentication_attempts").run();
}

/** Mulberry32, so every run tries the same traffic. */
function seededRandom(seed: number): () => number {
  let state = seed;
  return () => {
    state = (state + 0x6d2b79f5) | 0;
    let mixed = Math.imul(state ^ (state >>> 15), 1 | state);
    mixed = (mixed + Math.imul(mixed ^ (mixed >>> 7), 61 | mixed)) ^ mixed;
    return ((mixed ^ (mixed >>> 14)) >>> 0) / 4294967296;
  };
}
