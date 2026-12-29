import { z } from "zod";

import { authenticationRateLimitSchema } from "../shared/authentication";

export type SignInFailure = { message: string; retryAt?: number };

export type AuthenticationResult =
  { ok: true } | { ok: false; connectionLost: boolean; error: unknown };

const CONNECTION_LOST =
  "We couldn’t reach OpenBoard. Check your connection and try again.";
const UNAVAILABLE = "OpenBoard couldn’t finish that. Try again in a moment.";

/** The auth client rejects, rather than returning an error, when no reply came. */
export async function attemptAuthentication(
  request: () => Promise<{ error: unknown }>,
): Promise<AuthenticationResult> {
  try {
    const { error } = await request();
    return error ? { ok: false, connectionLost: false, error } : { ok: true };
  } catch (error) {
    return { ok: false, connectionLost: true, error };
  }
}

export function codeRequestFailure(
  result: Extract<AuthenticationResult, { ok: false }>,
  now: number,
): SignInFailure {
  if (result.connectionLost) return { message: CONNECTION_LOST };
  const limited = authenticationRateLimitSchema.safeParse(result.error);
  if (limited.success) {
    return {
      message:
        limited.data.limit === "recipient"
          ? "You’ve asked for several codes in a short time. If one arrived, the newest still works until it expires."
          : "Many people on your network are asking for codes right now. Your email address is fine.",
      retryAt: now + limited.data.retryAfterSeconds * 1000,
    };
  }
  if (errorCode(result.error) === "EMAIL_DELIVERY_FAILED") {
    return {
      message: "The email with your code could not be sent. Try again.",
    };
  }
  if (errorCode(result.error) === "INVALID_EMAIL") {
    return { message: "Check the email address and try again." };
  }
  return { message: UNAVAILABLE };
}

export function codeVerificationFailure(
  result: Extract<AuthenticationResult, { ok: false }>,
  now: number,
): SignInFailure {
  if (result.connectionLost) {
    return {
      message: `${CONNECTION_LOST} If your code no longer works, request a new one.`,
    };
  }
  const limited = authenticationRateLimitSchema.safeParse(result.error);
  if (limited.success) {
    return {
      message:
        limited.data.limit === "recipient"
          ? "Too many tries in a short time, so we didn’t check this code. It may still be right."
          : "Many people on your network are signing in right now, so we didn’t check this code. It may still be right.",
      retryAt: now + limited.data.retryAfterSeconds * 1000,
    };
  }
  switch (errorCode(result.error)) {
    case "INVALID_OTP":
    case "OTP_EXPIRED":
      return {
        message:
          "That code is invalid or expired. Request a new code if needed.",
      };
    case "TOO_MANY_ATTEMPTS":
      return {
        message:
          "That code was tried too many times and no longer works. Request a new code.",
      };
    default:
      return { message: UNAVAILABLE };
  }
}

/** Keeps a code readable however it was pasted, such as "123 456". */
export function signInCodeDigits(value: string): string {
  return value.replace(/\D/g, "").slice(0, 6);
}

export function formatWait(seconds: number): string {
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
}

function errorCode(error: unknown): string | undefined {
  return z.object({ code: z.string() }).safeParse(error).data?.code;
}
