import { expect, test } from "vitest";

import {
  attemptAuthentication,
  codeRequestFailure,
  codeVerificationFailure,
  formatWait,
  signInCodeDigits,
} from "../src/client/sign-in-failure";

// Intent: a refused sign-in names what happened, so a limit, a lost connection
// and a failed email are not reported as a bad code (QA groups H02 and L01).

const NOW = 1_800_000_000_000;

function refusal(error: unknown, connectionLost = false) {
  return { ok: false as const, connectionLost, error };
}

function limited(limit: "recipient" | "network", retryAfterSeconds: number) {
  return refusal({
    code: "AUTHENTICATION_RATE_LIMITED",
    limit,
    retryAfterSeconds,
    status: 429,
  });
}

test("gives a limited attempt its retry time without calling the code invalid", () => {
  for (const limit of ["recipient", "network"] as const) {
    const verify = codeVerificationFailure(limited(limit, 42), NOW);
    expect(verify.retryAt).toBe(NOW + 42_000);
    expect(verify.message).toContain("It may still be right.");
    expect(verify.message).not.toContain("invalid");
    expect(codeRequestFailure(limited(limit, 7), NOW).retryAt).toBe(
      NOW + 7_000,
    );
  }
});

test("tells a bad code, a spent code, a lost connection and a failed email apart", async () => {
  const lost = await attemptAuthentication(() =>
    Promise.reject(new TypeError("Failed to fetch")),
  );
  if (lost.ok) throw new Error("A rejected request cannot succeed.");
  const messages = [
    codeVerificationFailure(refusal({ code: "INVALID_OTP" }), NOW),
    codeVerificationFailure(refusal({ code: "TOO_MANY_ATTEMPTS" }), NOW),
    codeVerificationFailure(lost, NOW),
    codeRequestFailure(refusal({ code: "EMAIL_DELIVERY_FAILED" }), NOW),
  ].map(({ message }) => message);
  expect(messages).toEqual([
    "That code is invalid or expired. Request a new code if needed.",
    "That code was tried too many times and no longer works. Request a new code.",
    "We couldn’t reach OpenBoard. Check your connection and try again. If your code no longer works, request a new one.",
    "The email with your code could not be sent. Try again.",
  ]);
});

test("keeps all six digits of a pasted code", () => {
  for (const pasted of [
    "123456",
    "123 456",
    " 1 2 3 4 5 6 ",
    "123-456",
    "123\u00a0456\n",
    "Your OpenBoard sign-in code is 123456. It expires in five minutes.",
  ]) {
    expect(signInCodeDigits(pasted)).toBe("123456");
  }
});

test("shows a wait as minutes and seconds", () => {
  expect([5, 60, 754].map(formatWait)).toEqual(["0:05", "1:00", "12:34"]);
});
