import { useState } from "react";

import { authClient } from "./auth";
import { useSecondsUntil } from "./retry-wait";
import {
  attemptAuthentication,
  codeRequestFailure,
  type SignInFailure,
} from "./sign-in-failure";

export type CodeRequest = ReturnType<typeof useCodeRequest>;

/**
 * Asks for sign-in codes and remembers which address a return is waiting for.
 * A proposal's own return keeps its address, so it asks without one here.
 */
export function useCodeRequest(returnTo?: string) {
  const [failure, setFailure] = useState<SignInFailure>();
  const [sending, setSending] = useState(false);
  const wait = useSecondsUntil(failure?.retryAt);

  async function send(email: string): Promise<boolean> {
    setSending(true);
    setFailure(undefined);
    const result = await attemptAuthentication(() =>
      authClient.emailOtp.sendVerificationOtp({ email, type: "sign-in" }),
    );
    setSending(false);
    if (!result.ok) {
      setFailure(codeRequestFailure(result, Date.now()));
      return false;
    }
    if (returnTo) {
      window.sessionStorage.setItem(pendingSignInKey(returnTo), email);
    }
    return true;
  }

  return {
    clearFailure: () => setFailure(undefined),
    failure,
    send,
    sending,
    wait,
  };
}

const PENDING_SIGN_IN_PREFIX = "openboard:pending-sign-in:";

export function pendingSignInKey(returnTo: string): string {
  return `${PENDING_SIGN_IN_PREFIX}${returnTo}`;
}

/** Forgets every address waiting for a code, so nobody later in the tab sees it. */
export function forgetPendingSignIns(storage: Storage): void {
  for (const key of Object.keys(storage)) {
    if (key.startsWith(PENDING_SIGN_IN_PREFIX)) storage.removeItem(key);
  }
}
